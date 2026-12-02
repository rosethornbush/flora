import { Command } from "@sapphire/framework";
import { ApplicationIntegrationType, InteractionContextType } from "discord.js";
import { z } from "zod";

import { mastra } from "../../mastra";
import { resourceId, save, userContext } from "../../state";
import { ownerId } from "../config";
import { interactionSource } from "../context";
import { splitReply, textMessage } from "../messages";
import { standalone } from "../run-control";

export class AiCommand extends Command {
  override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription("Ask Flora a one-off question.")
        .setIntegrationTypes(
          ApplicationIntegrationType.GuildInstall,
          ApplicationIntegrationType.UserInstall,
        )
        .setContexts(
          InteractionContextType.Guild,
          InteractionContextType.BotDM,
          InteractionContextType.PrivateChannel,
        )
        .addStringOption((option) =>
          option.setName("prompt").setDescription("What do you want to ask?").setRequired(true),
        ),
    );
  }

  override async chatInputRun(interaction: Command.ChatInputCommandInteraction) {
    if (interaction.user.id !== ownerId) {
      await interaction.reply(textMessage("This bot is private.", true));
      return;
    }

    await interaction.deferReply();
    save(interactionSource(interaction));
    const controller = new AbortController();
    standalone.add(controller);
    const abortSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(600_000)]);
    try {
      const prompt = interaction.options.getString("prompt", true);
      const memoryStore = await mastra.getStorage()!.getStore("memory");
      const privateMemory = {
        profile: userContext(),
        workingMemory: (await memoryStore!.getResourceById({ resourceId }))?.workingMemory,
      };
      const checkPrivacy = async (candidate: string) => {
        const checked = await mastra
          .getAgent("publicPrivacy")
          .generate(JSON.stringify({ prompt, privateMemory, candidate }), {
            abortSignal,
            maxSteps: 1,
          });
        if (!z.object({ safe: z.boolean() }).parse(JSON.parse(checked.text)).safe)
          throw new Error("Public privacy check failed.");
      };
      const selected = await mastra
        .getAgent("publicContext")
        .generate(JSON.stringify({ prompt, privateMemory }), { abortSignal, maxSteps: 1 });
      const { context: safeContext } = z
        .object({ context: z.string().max(1500) })
        .parse(JSON.parse(selected.text));
      await checkPrivacy(safeContext);
      const response = await mastra.getAgent("publicAgent").generate(
        JSON.stringify({
          prompt,
          safeContext,
          sentAt: interaction.createdAt.toISOString(),
        }),
        { abortSignal },
      );
      if (response.tripwire) throw new Error("Public privacy check failed.");
      const text = response.text || "No text response returned.";
      await checkPrivacy(text);
      const [first, ...rest] = splitReply(text);
      await interaction.editReply(textMessage(rest.length ? `${first}...` : first));
    } catch (error) {
      this.container.logger.error(error);
      await interaction.editReply(
        textMessage(
          controller.signal.aborted
            ? "Stopped."
            : "Could not complete the privacy check. Try again.",
        ),
      );
    } finally {
      standalone.delete(controller);
    }
  }
}
