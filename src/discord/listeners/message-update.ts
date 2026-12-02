import { Listener } from "@sapphire/framework";
import { Events, type Message, type PartialMessage } from "discord.js";

import { getRun, getSource, save } from "../../state";
import { ownerId } from "../config";
import { cancelRun } from "../run-control";

export class MessageUpdateListener extends Listener {
  constructor(context: Listener.LoaderContext, options: Listener.Options) {
    super(context, { ...options, event: Events.MessageUpdate });
  }
  override async run(_old: Message | PartialMessage, message: Message | PartialMessage) {
    const source = getSource(message.id);
    if (!source || source.authorId !== ownerId || message.inGuild()) return;
    const updated = message.partial ? await message.fetch() : message;
    const editedAt = updated.editedAt?.toISOString();
    if (!editedAt || editedAt === source.editedAt) return;
    save({ ...source, editedAt });
    const run = source.runId ? getRun(source.runId) : undefined;
    if (run && ["running", "waiting"].includes(run.status)) await cancelRun(run.id);
  }
}
