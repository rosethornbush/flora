import { createHash } from "node:crypto";

import { createSignal } from "@mastra/core/agent";
import { container } from "@sapphire/framework";
import { z } from "zod";

import { mastra } from "../mastra";
import { memory } from "../mastra/memory";
import {
  events,
  getEvent,
  getSource,
  getJob,
  getRun,
  getWaitingRun,
  markDelivered,
  resourceId,
  save,
  sources,
  timezone,
  userContext,
  type Source,
} from "../state";
import { sourceContext } from "./context";
import { splitReply, textMessage } from "./messages";
import { active } from "./run-control";
import { getDmConversation } from "./runtime";

export function receiveCommunication(source: Source, body: string, catchup = false) {
  const id = `${source.provider}:${source.id}:${source.editedAt || source.deletedAt || "new"}`;
  if (getEvent(id)) return;
  save(source);
  save({
    kind: "event",
    id,
    source,
    body: body.slice(0, 60000),
    status: "pending",
    catchup,
    relatedSources: [],
    messageIds: [],
  });
}

export async function rememberNotification(
  text: string,
  id: string,
  source: Source,
  messageId?: string,
) {
  const thread = await getDmConversation();
  const signal = createSignal({
    type: "notification",
    id: `notification:${id}`,
    tagName: "owner-notification",
    createdAt: new Date(),
    contents: `[${sourceContext(source)}; event=${id}; discordSent=${messageId ? getSource(messageId)?.sentAt || "unknown" : "unknown"}]\n${text}`,
    attributes: {
      sourceId: source.id,
      provider: source.provider,
      sourceSentAt: source.sentAt,
      sourceChannelId: source.channelId,
      sourceUrl: source.url,
      messageId,
      timeBasis: source.timeBasis,
    },
    metadata: { messageIds: getEvent(id)?.messageIds || (messageId ? [messageId] : []) },
  });
  await memory.saveMessages({
    messages: [signal.toDBMessage({ resourceId, threadId: thread.id })],
  });
}

let recording: Promise<void> | undefined;
export function recordNotifications(signal?: AbortSignal) {
  if (recording) return recording;
  recording = (async () => {
    const pending = events("recording");
    if (!pending.length) return;
    const thread = await getDmConversation();
    if (
      [...active.keys()].some((id) => getRun(id)?.threadId === thread.id) ||
      getWaitingRun(thread.id) ||
      mastra.getAgent("agent").getActiveThreadRunId({ resourceId, threadId: thread.id })
    )
      return;
    for (const event of pending) {
      if (signal?.aborted) return;
      await rememberNotification(
        event.summary!,
        event.id,
        event.source,
        event.messageIds[0] || event.messageId,
      );
      save({ ...event, status: "delivered" });
      if (event.source.provider === "background") markDelivered(event.source.id);
    }
  })().finally(() => {
    recording = undefined;
  });
  return recording;
}

let processing: Promise<void> | undefined;
export function processCommunications(signal: AbortSignal) {
  if (processing) return processing;
  processing = processPending(signal).finally(() => {
    processing = undefined;
  });
  return processing;
}

async function processPending(signal: AbortSignal) {
  await recordNotifications(signal);
  const ordinary = events("pending", 25);
  const digests = ordinary.length ? [] : events("digest", 101);
  const pending = ordinary.length ? ordinary : digests.slice(0, 100);
  const ready = [...events("ready"), ...events("sending")];
  if (!pending.length && !ready.length) return;
  const owner = await container.client.users.fetch(process.env.DISCORD_OWNER_ID!);
  const channel = await owner.createDM();
  for (const event of ready) {
    if (signal.aborted) return;
    if (
      (event.source.runId && getRun(event.source.runId)?.status === "cancelled") ||
      (event.source.jobId && getJob(event.source.jobId)?.status === "cancelled")
    ) {
      save({ ...event, status: "ignored", body: undefined });
      continue;
    }
    const text = `${event.summary}\n-# ${event.source.provider} · ${event.source.timeBasis === "observed" ? "observed " : event.source.timeBasis === "received" ? "received " : ""}<t:${Math.floor(Date.parse(event.source.sentAt) / 1000)}:f>${event.source.url ? ` · [source](<${event.source.url}>)` : ""}`;
    const parts = splitReply(text);
    const messageIds = [...event.messageIds];
    const nonce = createHash("sha256")
      .update(`${event.id}:${messageIds.length}`)
      .digest("hex")
      .slice(0, 24);
    if (event.status === "sending") {
      if (messageIds.length >= parts.length) {
        save({ ...event, status: "recording" });
        continue;
      }
      const recorded = sources().find(
        (source) =>
          source.eventId === event.id &&
          source.partIndex === messageIds.length &&
          source.direction === "outgoing",
      );
      const prior = recorded
        ? undefined
        : [...(await channel.messages.fetch({ limit: 100 })).values()].find(
            (message) => message.nonce === nonce,
          );
      if (prior)
        save({
          kind: "source",
          provider: "discord",
          id: prior.id,
          channelId: channel.id,
          authorId: prior.author.id,
          sentAt: prior.createdAt.toISOString(),
          receivedAt: new Date().toISOString(),
          url: prior.url,
          eventId: event.id,
          partIndex: messageIds.length,
          direction: "outgoing",
        });
      const recoveredId = recorded?.id || prior?.id;
      if (recoveredId) {
        messageIds.push(recoveredId);
        save({
          ...event,
          status: messageIds.length >= parts.length ? "recording" : "ready",
          messageId: recoveredId,
          messageIds,
          body: undefined,
        });
      } else
        save({
          ...event,
          status: "failed",
          error: "Delivery uncertain after interruption; review before retrying.",
          body: undefined,
        });
      continue;
    }
    try {
      let stopped = false;
      for (let index = messageIds.length; index < parts.length; index++) {
        if (
          signal.aborted ||
          (event.source.runId && getRun(event.source.runId)?.status === "cancelled") ||
          (event.source.jobId && getJob(event.source.jobId)?.status === "cancelled")
        ) {
          stopped = true;
          break;
        }
        save({ ...event, status: "sending", messageIds, messageId: messageIds.at(-1) });
        const partNonce = createHash("sha256")
          .update(`${event.id}:${index}`)
          .digest("hex")
          .slice(0, 24);
        const parentId =
          event.source.provider === "discord"
            ? event.source.id
            : event.relatedSources.find(
                (source) => source.provider === "discord" && source.channelId === channel.id,
              )?.id;
        const message = await channel.send({
          ...textMessage(parts[index]),
          nonce: partNonce,
          enforceNonce: true,
          reply: parentId ? { messageReference: parentId, failIfNotExists: false } : undefined,
        });
        save({
          kind: "source",
          provider: "discord",
          id: message.id,
          channelId: channel.id,
          authorId: message.author.id,
          sentAt: message.createdAt.toISOString(),
          receivedAt: new Date().toISOString(),
          url: message.url,
          eventId: event.id,
          partIndex: index,
          replyTo: message.reference?.messageId,
          direction: "outgoing",
        });
        messageIds.push(message.id);
        save({ ...event, status: "ready", messageId: message.id, messageIds, body: undefined });
      }
      save({
        ...event,
        status: stopped ? (signal.aborted ? "ready" : "ignored") : "recording",
        messageId: messageIds.at(-1),
        messageIds,
        body: undefined,
      });
    } catch (error) {
      save({
        ...event,
        status: "failed",
        body: undefined,
        messageIds,
        error: "Delivery may have happened; review before retrying.",
      });
      throw error;
    }
  }
  if (!pending.length || signal.aborted) return;
  const memoryStore = await mastra.getStorage()!.getStore("memory");
  try {
    const result = await mastra.getAgent("triager").generate(
      JSON.stringify({
        now: new Date().toLocaleString("en-US", { timeZone: timezone }),
        timezone,
        context: userContext(),
        workingMemory: (await memoryStore!.getResourceById({ resourceId }))?.workingMemory,
        priorUpdates: events()
          .filter((event) => ["delivered", "recording", "ready"].includes(event.status))
          .slice(0, 20)
          .map((event) => ({ source: event.source, text: event.summary })),
        digestOnly: !ordinary.length,
        incoming: pending.map((event) => ({
          id: event.id,
          source: event.source,
          body: (event.body || event.summary || "").slice(0, 6000),
          catchup: event.catchup,
        })),
      }),
      { maxSteps: 1, abortSignal: signal },
    );
    const { updates } = z
      .object({
        updates: z
          .array(
            z.object({
              eventIds: z.array(z.string()).min(1),
              text: z.string().min(1).max(2500),
              urgent: z.boolean(),
            }),
          )
          .max(25),
      })
      .parse(JSON.parse(result.text));
    const claimed = new Set<string>();
    if (!ordinary.length && updates.length > 1)
      throw new Error("Catchup must produce one combined update.");
    for (const update of updates) {
      if (
        update.eventIds.some((id) => !pending.some((event) => event.id === id) || claimed.has(id))
      )
        throw new Error("Triage returned invalid or duplicate source IDs.");
      for (const id of update.eventIds) claimed.add(id);
    }
    signal.throwIfAborted();
    for (const update of updates) {
      for (const [index, id] of update.eventIds.entries()) {
        const event = getEvent(id)!;
        const group = update.eventIds.map((eventId) => getEvent(eventId)!);
        const defer = ordinary.length
          ? !update.urgent && group.every((item) => item.catchup)
          : digests.length > 100;
        save({
          ...event,
          status: index === 0 ? (defer ? "digest" : "ready") : "ignored",
          summary: update.text,
          body: undefined,
          relatedSources:
            index === 0
              ? group.flatMap((item) =>
                  item.relatedSources.length ? item.relatedSources : [item.source],
                )
              : [],
        });
      }
    }
    for (const event of pending)
      if (!claimed.has(event.id)) save({ ...event, status: "ignored", body: undefined });
  } catch (error) {
    for (const event of pending)
      save({
        ...event,
        status: "failed",
        body: undefined,
        error: "Triage failed; inspect original source before retrying.",
      });
    throw error;
  }
}
