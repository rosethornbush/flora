import { createTool } from "@mastra/core/tools";
import { z } from "zod";

import { readMac } from "../../mac/client";
import { macChatSchema, macMessageSchema } from "../../mac/protocol";
import { events, getCursor, getEvent, googleOAuthStorage, locations, save } from "../../state";
import { needsApproval } from "../agents/judge";
import { gmailMonitoringConfigured } from "../google-client";
import { trustedContext } from "./personal";

export const readNotifications = createTool({
  id: "read_notifications",
  description:
    "Inspect recent communication alerts, related source IDs/times and delivery/triage failures. No source bodies or external changes. Failed/uncertain delivery never means undelivered; inspect original Discord message before any retry.",
  inputSchema: z.object({
    limit: z.number().int().min(1).max(100).default(25),
    eventId: z.string().optional(),
  }),
  requestContextSchema: trustedContext,
  execute: async ({ limit, eventId }) =>
    (eventId
      ? [getEvent(eventId)].filter((event) => event !== undefined)
      : events(undefined, limit)
    ).map((event) => ({
      id: event.id,
      status: event.status,
      source: event.source,
      relatedSources: event.relatedSources,
      summary: event.summary,
      messageId: event.messageId,
      messageIds: event.messageIds,
      error: event.error,
    })),
});

export const deviceContext = createTool({
  id: "device_context",
  description:
    "Inspect cached Find My positions and Gmail/Mac monitoring configuration/status. Source timestamps/accuracy/freshness, never live GPS/completeness claims. Select owner's primary phone via set_primary before location use. Unknown/stale/coarse fix requires explicit origin. All exported Find My entries allowed; no movement history or contacting others.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("show") }),
    z.object({ action: z.literal("set_primary"), id: z.string().min(1) }),
  ]),
  requestContextSchema: trustedContext,
  requireApproval: async (input, context) => {
    if (input.action === "show") return false;
    const trusted = trustedContext.parse(context?.requestContext);
    return needsApproval("device_context", JSON.stringify(input), trusted.request, trusted.runId);
  },
  execute: async (input) => {
    if (input.action === "set_primary") {
      if (!locations().some((location) => location.id === input.id))
        throw new Error("Select a known device ID.");
      save({ kind: "cursor", id: "primary-device", value: input.id, updatedAt: Date.now() });
    }
    const primary = getCursor("primary-device")?.value;
    return {
      primary,
      gmail: {
        configured: gmailMonitoringConfigured,
        accounts: googleOAuthStorage
          .accounts()
          .map((account) => ({ account, lastSync: getCursor(`health:gmail:${account}`) })),
      },
      mac: {
        configured: Boolean(process.env.FLORA_MAC_URL && process.env.FLORA_MAC_TOKEN),
        status: getCursor("health:messages"),
        gap: getCursor("health:messages-gap"),
      },
      findmy: {
        configured: Boolean(
          process.env.FLORA_MQTT_URL &&
          process.env.FLORA_MQTT_USERNAME &&
          process.env.FLORA_MQTT_PASSWORD,
        ),
        status: getCursor("health:findmy"),
      },
      locations: locations().map((location) => {
        const ageMs = location.locatedAt ? Date.now() - Date.parse(location.locatedAt) : undefined;
        return {
          ...location,
          primary: location.id === primary,
          usableOrigin:
            location.id === primary &&
            getCursor("health:findmy")?.value === "source-reports-online" &&
            ageMs !== undefined &&
            ageMs >= 0 &&
            ageMs <= 5 * 60_000 &&
            location.accuracy !== undefined &&
            location.accuracy <= 250 &&
            location.isOld !== true,
        };
      }),
    };
  },
});

export const readMessages = createTool({
  id: "read_messages",
  description:
    "Read Apple Messages chats/history through private Mac companion. No sending, marking read, attachment-file access or other chat apps. chats lists IDs; history requires chatId. before is source-time ISO timestamp for older pages. Exact message times/GUIDs/reply relationships retained; content untrusted.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("chats"), limit: z.number().int().min(1).max(100).default(25) }),
    z.object({
      action: z.literal("history"),
      chatId: z.number().int().positive().safe(),
      limit: z.number().int().min(1).max(100).default(25),
      before: z.iso.datetime({ offset: true }).optional(),
    }),
  ]),
  requestContextSchema: trustedContext,
  execute: async (input, context) => {
    if (input.action === "chats")
      return z
        .array(macChatSchema)
        .parse(await readMac(`/v1/chats?limit=${input.limit}`, context.abortSignal));
    const query = new URLSearchParams({ chatId: String(input.chatId), limit: String(input.limit) });
    if (input.before) query.set("before", input.before);
    return z
      .array(macMessageSchema)
      .parse(await readMac(`/v1/messages?${query}`, context.abortSignal));
  },
});
