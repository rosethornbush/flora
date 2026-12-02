import { setTimeout as delay } from "node:timers/promises";

import { container } from "@sapphire/framework";
import { z } from "zod";

import { macEventSchema, macMessageSchema } from "../mac/protocol";
import { getCursor, getSource, save, sources } from "../state";
import { receiveCommunication } from "./communications";

export async function readMac(path: string, signal?: AbortSignal) {
  if (!process.env.FLORA_MAC_URL || !process.env.FLORA_MAC_TOKEN)
    throw new Error("Mac companion not configured.");
  const url = new URL(path, process.env.FLORA_MAC_URL);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Mac companion requires private HTTPS.");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.FLORA_MAC_TOKEN}` },
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20000)]),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Mac companion unavailable (${response.status}).`);
  return response.json();
}

export async function watchMac(signal: AbortSignal) {
  if (!process.env.FLORA_MAC_URL || !process.env.FLORA_MAC_TOKEN) return;
  while (!signal.aborted) {
    const controller = new AbortController();
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const cursor = getCursor("messages");
      const url = new URL("/v1/events", process.env.FLORA_MAC_URL);
      if (url.protocol !== "https:" || url.username || url.password)
        throw new Error("Private HTTPS required.");
      if (cursor) {
        url.searchParams.set("after", cursor.value);
        url.searchParams.set("generation", cursor.generation!);
      }
      const resetWatchdog = () => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = setTimeout(() => controller.abort(), 45000);
      };
      resetWatchdog();
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${process.env.FLORA_MAC_TOKEN}` },
        signal: AbortSignal.any([signal, controller.signal]),
        redirect: "error",
      });
      if (!response.ok || !response.body) throw new Error("Mac companion unavailable.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!signal.aborted) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        if (buffer.length > 2_000_000) throw new Error("Mac event frame too large.");
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const event = macEventSchema.parse(JSON.parse(buffer.slice(0, newline)));
          buffer = buffer.slice(newline + 1);
          resetWatchdog();
          if (event.type === "baseline") {
            save({
              kind: "cursor",
              id: "messages",
              value: String(event.cursor),
              generation: event.generation,
              updatedAt: Date.now(),
            });
            if (event.reset) {
              save({
                kind: "cursor",
                id: "health:messages-gap",
                value:
                  "Database replaced; earlier gap cannot be verified. New-arrival baseline established.",
                updatedAt: Date.now(),
              });
              container.logger.warn("Messages database replaced; established a new baseline.");
            }
            void reconcileMacEdits(AbortSignal.any([signal, controller.signal])).catch(() =>
              container.logger.warn(
                "Messages edit reconciliation unavailable; re-read sources before using them.",
              ),
            );
          } else if (event.type === "message") {
            const current = getCursor("messages")!;
            if (!event.message.is_from_me)
              receiveMacMessage(
                event.message,
                Date.now() - Date.parse(event.message.created_at) > 5 * 60_000,
              );
            if (!event.message.type)
              save({
                ...current,
                value: String(Math.max(Number(current.value), event.message.id)),
                updatedAt: Date.now(),
              });
          } else if (event.type === "overflow") {
            const current = getCursor("messages")!;
            save({
              ...current,
              value: String(Math.min(Number(current.value), event.cursor)),
              updatedAt: Date.now(),
            });
            throw new Error("Messages watcher overflow; reconnecting from saved cursor.");
          } else if (event.type === "unavailable") throw new Error("Messages unavailable.");
          save({ kind: "cursor", id: "health:messages", value: "ready", updatedAt: Date.now() });
          newline = buffer.indexOf("\n");
        }
      }
      await reader.cancel();
      if (!signal.aborted) throw new Error("Messages stream ended.");
    } catch {
      save({ kind: "cursor", id: "health:messages", value: "unavailable", updatedAt: Date.now() });
      if (!signal.aborted) container.logger.warn("Mac Messages unavailable; retaining cursor.");
    } finally {
      if (watchdog) clearTimeout(watchdog);
      controller.abort();
    }
    if (!signal.aborted) await delay(15000, undefined, { signal }).catch(() => {});
  }
}

function receiveMacMessage(message: z.infer<typeof macMessageSchema>, catchup: boolean) {
  receiveCommunication(
    {
      kind: "source",
      provider: "messages",
      id: message.guid,
      channelId: String(message.chat_id),
      authorId: message.sender,
      sentAt: message.created_at,
      receivedAt: new Date().toISOString(),
      editedAt: message.edited_at,
      deletedAt: message.unsent_at,
      replyTo: message.reply_to_guid,
      direction: "incoming",
    },
    JSON.stringify({
      sender: message.sender_name || message.sender,
      text: message.text,
      replyTo: message.reply_to_guid,
      change: message.type || (message.unsent_at ? "unsent" : message.edited_at ? "edited" : "new"),
    }),
    catchup,
  );
}

async function reconcileMacEdits(signal: AbortSignal) {
  const chats = [
    ...new Set(
      sources()
        .filter((source) => source.provider === "messages" && /^\d+$/.test(source.channelId))
        .map((source) => source.channelId),
    ),
  ].slice(0, 10);
  for (const chat of chats) {
    const recent = z
      .array(macMessageSchema)
      .parse(await readMac(`/v1/messages?chatId=${encodeURIComponent(chat)}&limit=50`, signal));
    for (const message of recent) {
      const prior = getSource(message.guid);
      if (
        prior &&
        !message.is_from_me &&
        (message.edited_at !== prior.editedAt || message.unsent_at !== prior.deletedAt)
      )
        receiveMacMessage(message, true);
    }
  }
}
