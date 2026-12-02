import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from "discord.js";

import type { Source } from "../state";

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
