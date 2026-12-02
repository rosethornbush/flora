import { container } from "@sapphire/framework";
import { DiscordAPIError } from "discord.js";

import { getRun, getSource, save, type Run } from "../state";
import { pendingMessage, splitReply, textMessage } from "./messages";

export async function deliver(channelId: string, text: string, run?: Run, runId = run?.id) {
  const channel = await container.client.channels.fetch(channelId);
  if (!channel?.isSendable()) throw new Error("Discord channel is unavailable.");
  let id = "";
  const context = run || (runId ? getRun(runId) : undefined);
  const parent = context?.ownerMessages.at(-1)?.source || context?.source;
  const parentId =
    parent?.provider === "discord" && parent.channelId === channelId
      ? parent.eventType === "interaction"
        ? parent.replyTo
        : parent.id
      : undefined;
  for (const chunk of run ? [""] : splitReply(text)) {
    const message = await channel.send({
      ...(run ? pendingMessage(run) : textMessage(chunk)),
      reply: parentId ? { messageReference: parentId, failIfNotExists: false } : undefined,
    });
    id = message.id;
    save({
      kind: "source",
      provider: "discord",
      id,
      channelId,
      authorId: message.author.id,
      sentAt: message.createdAt.toISOString(),
      receivedAt: new Date().toISOString(),
      url: message.url,
      runId,
      replyTo: message.reference?.messageId,
      direction: "outgoing",
    });
  }
  return id;
}
export async function editMessage(channelId: string, messageId: string, text: string) {
  const channel = await container.client.channels.fetch(channelId);
  if (!channel?.isSendable()) throw new Error("Discord channel is unavailable.");
  await channel.messages.edit(messageId, textMessage(text));
  const source = getSource(messageId);
  if (source) save({ ...source, editedAt: new Date().toISOString() });
}

export async function finishQuestion(
  channelId: string,
  question: NonNullable<Run["pending"]>,
  answered: boolean,
) {
  if (!question.messageId) return;
  const channel = await container.client.channels.fetch(channelId);
  if (!channel?.isSendable()) throw new Error("Discord channel is unavailable.");
  try {
    if (answered && question.kind === "approval") await channel.messages.delete(question.messageId);
    else
      await channel.messages.edit(
        question.messageId,
        textMessage(answered ? "-# Answered." : "Cancelled."),
      );
  } catch (error) {
    if (!(error instanceof DiscordAPIError) || error.code !== 10008) throw error;
  }
}
