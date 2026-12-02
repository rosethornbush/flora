import { createHash } from "node:crypto";

import { createSignal } from "@mastra/core/agent";
import { container } from "@sapphire/framework";
import { z } from "zod";

import { mastra } from "../mastra";
import {
  events,
  getEvent,
  getSource,
  resourceId,
  save,
  sources,
  timezone,
  userContext,
  type Source,
} from "../state";
import { textMessage } from "./messages";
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
    createdAt: messageId ? getSource(messageId)?.sentAt : new Date(),
    contents: text,
    attributes: {
      sourceId: source.id,
      provider: source.provider,
      sourceSentAt: source.sentAt,
      sourceChannelId: source.channelId,
      sourceUrl: source.url,
      messageId,
    },
  });
  const result = mastra.getAgent("agent").sendSignal(signal, {
    resourceId,
    threadId: thread.id,
    ifActive: { behavior: "persist" },
    ifIdle: { behavior: "persist" },
  });
  await result.accepted;
  await result.persisted;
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
  const ordinary = events("pending", 25);
  const digests = ordinary.length ? [] : events("digest", 101);
  const pending = ordinary.length ? ordinary : digests.slice(0, 100);
  const ready = [...events("ready"), ...events("sending"), ...events("recording")];
  if (!pending.length && !ready.length) return;
  const owner = await container.client.users.fetch(process.env.DISCORD_OWNER_ID!);
  const channel = await owner.createDM();
  for (const event of ready) {
    if (signal.aborted) return;
    const nonce = createHash("sha256").update(event.id).digest("hex").slice(0, 24);
    if (event.status === "recording") {
      await rememberNotification(event.summary!, event.id, event.source, event.messageId);
      save({ ...event, status: "delivered" });
      continue;
    }
    if (event.status === "sending") {
      const recorded = sources().find(
        (source) => source.eventId === event.id && source.direction === "outgoing",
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
          direction: "outgoing",
        });
      const recoveredId = recorded?.id || prior?.id;
      if (recoveredId) {
        save({ ...event, status: "recording", messageId: recoveredId, body: undefined });
      } else
        save({
          ...event,
          status: "failed",
          error: "Delivery uncertain after interruption; review before retrying.",
          body: undefined,
        });
      continue;
    }
    save({ ...event, status: "sending" });
    const text = `${event.summary}\n-# ${event.source.provider} · <t:${Math.floor(Date.parse(event.source.sentAt) / 1000)}:f>${event.source.url ? ` · [source](<${event.source.url}>)` : ""}`;
    try {
      const message = await channel.send({ ...textMessage(text), nonce, enforceNonce: true });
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
        direction: "outgoing",
      });
      save({ ...event, status: "recording", messageId: message.id, body: undefined });
    } catch (error) {
      save({
        ...event,
        status: "failed",
        body: undefined,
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
