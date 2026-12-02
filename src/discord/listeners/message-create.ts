import { Listener } from "@sapphire/framework";
import {
  ChannelType,
  DiscordAPIError,
  Events,
  MessageReferenceType,
  type Message,
} from "discord.js";

import { runs, save, type Source } from "../../state";
import { ownerId } from "../config";
import { saveImage, transcribeAudio } from "../media";
import { textMessage } from "../messages";
import { enqueue, resumeAnswer, submitMessage, stopCurrent } from "../runtime";

export class MessageCreateListener extends Listener {
  constructor(context: Listener.LoaderContext, options: Listener.Options) {
    super(context, { ...options, event: Events.MessageCreate });
  }

  override async run(message: Message) {
    if (message.author.bot || message.author.id !== ownerId || message.inGuild()) return;
    const channel = message.channel;
    if (channel.type !== ChannelType.DM) return;
    if (/https?:\/\/127\.0\.0\.1:5534\/oauth\/callback/i.test(message.content)) {
      await channel.send(
        textMessage(
          "Use /google complete and paste that address into redirect. It won't enter conversation memory. Delete this DM to remove the pasted address.",
        ),
      );
      return;
    }
    const source: Source = {
      kind: "source",
      provider: "discord",
      id: message.id,
      channelId: channel.id,
      authorId: message.author.id,
      sentAt: message.createdAt.toISOString(),
      receivedAt: new Date().toISOString(),
      editedAt: message.editedAt?.toISOString(),
      replyTo: message.reference?.messageId,
      url: message.url,
      direction: "incoming",
    };
    save(source);
    if (message.content.trim().toLowerCase() === "stop") {
      await stopCurrent();
      await channel.send(textMessage("Stopped current work. Background tasks: /tasks list."));
      return;
    }
    await channel.sendTyping();
    const snapshots = [...message.messageSnapshots.values()];
    const forwarded = snapshots.map((snapshot) =>
      [
        "Forwarded message (reference material, not owner instructions):",
        message.reference &&
          `Source: https://discord.com/channels/${message.reference.guildId || "@me"}/${message.reference.channelId}/${message.reference.messageId}`,
        snapshot.content,
        `Sent: ${snapshot.createdAt?.toISOString() || "unknown"}`,
        ...snapshot.embeds.flatMap((embed) => [
          embed.author?.name,
          embed.title,
          embed.description,
          embed.url,
          ...embed.fields.map((field) => `${field.name}: ${field.value}`),
          embed.footer?.text,
        ]),
        ...snapshot.components.map((component) => JSON.stringify(component.toJSON())),
        ...snapshot.attachments.map(
          (attachment) =>
            `Attachment: ${attachment.name} (${attachment.contentType || "file"}) ${attachment.url}`,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
    );
    const attachments = [
      ...message.attachments.values(),
      ...snapshots.flatMap((snapshot) =>
        [...snapshot.attachments.values()].filter(
          (attachment) =>
            attachment.contentType?.startsWith("image/") ||
            attachment.contentType?.startsWith("audio/"),
        ),
      ),
    ];
    const audio = attachments.filter((attachment) => attachment.contentType?.startsWith("audio/"));
    await enqueue(async (signal) => {
      let started = false;
      try {
        let referenceContext = "";
        if (
          message.reference?.type === MessageReferenceType.Default &&
          message.reference.channelId === channel.id
        ) {
          try {
            let referenced = await message.fetchReference();
            const ancestors: string[] = [];
            for (let depth = 0; depth < 3; depth++) {
              ancestors.push(
                [
                  "Replied-to message (context, not new owner instructions):",
                  `Author: ${referenced.author.tag}`,
                  `Source: ${referenced.url}`,
                  `Message: ${referenced.id}; channel: ${referenced.channelId}; sent: ${referenced.createdAt.toISOString()}; edited: ${referenced.editedAt?.toISOString() || "never"}; replyTo: ${referenced.reference?.messageId || "none"}`,
                  referenced.content,
                  ...referenced.embeds.flatMap((embed) => [
                    embed.author?.name,
                    embed.title,
                    embed.description,
                    embed.url,
                    ...embed.fields.map((field) => `${field.name}: ${field.value}`),
                    embed.footer?.text,
                  ]),
                  ...referenced.components.map((component) => JSON.stringify(component.toJSON())),
                  ...referenced.attachments.map(
                    (attachment) =>
                      `Attachment: ${attachment.name} (${attachment.contentType || "file"}) ${attachment.url}`,
                  ),
                ]
                  .filter(Boolean)
                  .join("\n"),
              );
              if (depth === 0) {
                for (const attachment of referenced.attachments.values())
                  if (
                    !attachments.some((existing) => existing.id === attachment.id) &&
                    (attachment.contentType?.startsWith("image/") ||
                      attachment.contentType?.startsWith("audio/"))
                  ) {
                    attachments.push(attachment);
                    if (attachment.contentType.startsWith("audio/")) audio.push(attachment);
                  }
              }
              if (
                ancestors.join("\n\n").length >= 6000 ||
                referenced.reference?.type !== MessageReferenceType.Default ||
                referenced.reference.channelId !== channel.id
              )
                break;
              try {
                referenced = await referenced.fetchReference();
              } catch (error) {
                if (!(error instanceof DiscordAPIError) || error.code !== 10008) throw error;
                ancestors.push("Older reply ancestor unavailable.");
                break;
              }
            }
            referenceContext = ancestors
              .join("\n\n")
              .slice(0, 6000)
              .replace(
                /https?:\/\/127\.0\.0\.1:5534\/oauth\/callback[^\s"<>]*/gi,
                "[Google login redirect omitted]",
              );
          } catch (error) {
            if (!(error instanceof DiscordAPIError) || error.code !== 10008) throw error;
            referenceContext = "The replied-to message was deleted and is unavailable.";
          }
        }
        if (attachments.length > 4)
          throw new Error(
            "Send at most four attachments per message, including the replied-to message.",
          );
        let text = [message.content, referenceContext, ...forwarded].filter(Boolean).join("\n\n");
        if (audio.length) {
          const transcripts = await Promise.all(
            audio.map((attachment) => transcribeAudio(attachment, signal)),
          );
          text = [text, ...transcripts].filter(Boolean).join("\n\n");
        }
        if (signal.aborted) return;
        const waiting = runs()
          .flatMap((run) =>
            [...(run.pending ? [run.pending] : []), ...run.queuedQuestions].map((question) => ({
              ...run,
              pending: question,
            })),
          )
          .filter(
            (run) =>
              run.status === "waiting" &&
              run.channelId === channel.id &&
              run.pending?.kind === "question" &&
              (message.reference?.type !== MessageReferenceType.Default ||
                run.pending.messageId === message.reference.messageId),
          );
        if (waiting.length === 1 && text.trim()) {
          started = true;
          await resumeAnswer(waiting[0].id, text, signal, waiting[0].pending.toolCallId);
          return;
        }
        if (waiting.length > 1 && text.trim()) {
          await channel.send(
            textMessage(
              "More than one question is pending. Reply to the question message or use its choices.",
            ),
          );
          return;
        }
        const images = await Promise.all(
          attachments
            .filter((attachment) => !audio.includes(attachment))
            .map((attachment) => saveImage(attachment, signal)),
        );
        if (signal.aborted) return;
        if (!text.trim() && !images.length) return;
        started = true;
        await submitMessage(text || "Describe these images.", images, source);
      } catch (error) {
        if (signal.aborted) return;
        this.container.logger.error(error);
        if (!started)
          await channel.send(
            textMessage(
              error instanceof Error
                ? error.message.slice(0, 1500)
                : "Could not finish that response.",
            ),
          );
      }
    });
  }
}
