import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from "discord.js";

import type { Source } from "../state";

export function redactLoginLinks(text: string) {
  return text.replace(
    /https?:\/\/(?:(?:accounts\.google\.com|auth\.openai\.com|todoist\.com\/oauth|127\.0\.0\.1:5534\/oauth\/callback)[^\s"<>]*|[^/\s"<>]+\/oauth\/(?:google|todoist)\/callback[^\s"<>]*)/gi,
    "[login URL omitted]",
  );
}

export function sourceContext(source: Source) {
  return [
    `${source.provider}:${source.id}`,
    `channel=${source.channelId}`,
    source.authorId ? `author=${source.authorId}` : undefined,
    `${source.timeBasis === "received" ? "providerReceived" : source.timeBasis === "observed" ? "observed" : "sent"}=${source.sentAt}`,
    `floraReceived=${source.receivedAt}`,
    source.editedAt ? `edited=${source.editedAt}` : undefined,
    source.deletedAt ? `deleted=${source.deletedAt}` : undefined,
    source.deletionObservedAt ? `deletionObserved=${source.deletionObservedAt}` : undefined,
    source.replyTo ? `reply=${source.replyTo}` : undefined,
    source.url,
  ]
    .filter(Boolean)
    .join("; ");
}

export function interactionSource(
  interaction:
    | ButtonInteraction
    | StringSelectMenuInteraction
    | ModalSubmitInteraction
    | ChatInputCommandInteraction,
): Source {
  if (!interaction.channelId) throw new Error("Discord channel unavailable.");
  const message = interaction.isMessageComponent()
    ? interaction.message
    : interaction.isModalSubmit()
      ? interaction.message
      : undefined;
  return {
    kind: "source",
    provider: "discord",
    id: interaction.id,
    eventType: "interaction",
    channelId: interaction.channelId,
    authorId: interaction.user.id,
    sentAt: interaction.createdAt.toISOString(),
    receivedAt: new Date().toISOString(),
    replyTo: message?.id,
    url: message?.url,
    direction: "incoming",
  };
}
