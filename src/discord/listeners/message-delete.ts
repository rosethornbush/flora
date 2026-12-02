import { Listener } from "@sapphire/framework";
import { Events, type Message, type PartialMessage } from "discord.js";

import { getRun, getSource, save } from "../../state";
import { ownerId } from "../config";
import { cancelRun } from "../run-control";

export class MessageDeleteListener extends Listener {
  constructor(context: Listener.LoaderContext, options: Listener.Options) {
    super(context, { ...options, event: Events.MessageDelete });
  }
  override async run(message: Message | PartialMessage) {
    const source = getSource(message.id);
    if (!source || source.authorId !== ownerId || message.inGuild()) return;
    save({ ...source, deletionObservedAt: new Date().toISOString() });
    const run = source.runId ? getRun(source.runId) : undefined;
    if (run && ["running", "waiting"].includes(run.status)) await cancelRun(run.id);
  }
}
