import { gmail } from "@googleapis/gmail";
import { container } from "@sapphire/framework";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";

import {
  getGoogleAccounts,
  gmailMonitoringConfigured,
  GoogleLoginRequiredError,
} from "../mastra/google-client";
import { readMessagePart } from "../mastra/tools/google";
import { publicOrigin } from "../oauth-config";
import { getCursor, save } from "../state";
import { receiveCommunication } from "./communications";

const verifier = new OAuth2Client();
const syncing = new Map<string, Promise<void>>();
const dirty = new Set<string>();
const apiError = z.object({ code: z.number() });
export function syncGmail(account: string) {
  const pending = syncing.get(account);
  if (pending) {
    dirty.add(account);
    return pending;
  }
  const sync = (async () => {
    do {
      dirty.delete(account);
      await readUpdates(account);
    } while (dirty.has(account));
  })()
    .then(() => {
      save({
        kind: "cursor",
        id: `health:gmail:${account}`,
        value: "ready",
        updatedAt: Date.now(),
      });
    })
    .catch((error) => {
      save({
        kind: "cursor",
        id: `health:gmail:${account}`,
        value: "unavailable",
        updatedAt: Date.now(),
      });
      throw error;
    })
    .finally(() => syncing.delete(account));
  syncing.set(account, sync);
  return sync;
}

async function readUpdates(account: string) {
  const startedAt = Date.now();
  const [{ auth }] = await getGoogleAccounts(account);
  const api = gmail({ version: "v1", auth });
  const id = `gmail:${account}`;
  const cursor = getCursor(id);
  const watch = getCursor(`gmail-watch:${account}`);
  if (
    !cursor ||
    !watch ||
    Date.now() - watch.updatedAt >= 24 * 60 * 60_000 ||
    (watch.expiresAt || 0) - Date.now() < 60 * 60_000
  ) {
    const { data } = await api.users.watch(
      {
        userId: "me",
        requestBody: {
          topicName: process.env.FLORA_GMAIL_TOPIC,
          labelIds: ["INBOX"],
          labelFilterBehavior: "INCLUDE",
        },
      },
      { timeout: 30_000 },
    );
    if (!data.historyId || !data.expiration)
      throw new Error("Gmail watch returned no cursor/expiration.");
    save({
      kind: "cursor",
      id: `gmail-watch:${account}`,
      value: data.historyId,
      expiresAt: Number(data.expiration),
      updatedAt: Date.now(),
    });
    if (!cursor) {
      save({ kind: "cursor", id, value: data.historyId, updatedAt: startedAt });
      return;
    }
  }
  if (!cursor) throw new Error("Gmail monitoring baseline unavailable.");
  const messageIds = new Set<string>();
  let nextCursor = cursor.value;
  let pageToken: string | undefined;
  try {
    do {
      const { data } = await api.users.history.list(
        { userId: "me", startHistoryId: cursor.value, historyTypes: ["messageAdded"], pageToken },
        { timeout: 30_000 },
      );
      for (const history of data.history || [])
        for (const added of history.messagesAdded || [])
          if (added.message?.id) messageIds.add(added.message.id);
      if (data.historyId) nextCursor = data.historyId;
      pageToken = data.nextPageToken || undefined;
    } while (pageToken);
  } catch (error) {
    if (!apiError.safeParse(error).success || apiError.parse(error).code !== 404) throw error;
    const { data: profile } = await api.users.getProfile({ userId: "me" }, { timeout: 30_000 });
    if (!profile.historyId) throw new Error("Gmail resynchronization returned no cursor.");
    nextCursor = profile.historyId;
    do {
      const { data } = await api.users.messages.list(
        {
          userId: "me",
          labelIds: ["INBOX"],
          q: `after:${Math.floor(cursor.updatedAt / 1000)}`,
          pageToken,
          maxResults: 100,
        },
        { timeout: 30_000 },
      );
      for (const message of data.messages || []) if (message.id) messageIds.add(message.id);
      pageToken = data.nextPageToken || undefined;
    } while (pageToken);
  }
  for (const messageId of messageIds) {
    let data;
    try {
      ({ data } = await api.users.messages.get(
        { userId: "me", id: messageId, format: "full" },
        { timeout: 30_000 },
      ));
    } catch (error) {
      if (apiError.safeParse(error).success && apiError.parse(error).code === 404) continue;
      throw error;
    }
    if (!data.labelIds?.includes("INBOX")) continue;
    const sentAt = new Date(Number(data.internalDate)).toISOString();
    const headers = data.payload?.headers?.filter((header) =>
      ["from", "to", "subject", "date", "message-id"].includes(header.name?.toLowerCase() || ""),
    );
    const internetMessageId = headers
      ?.find((header) => header.name?.toLowerCase() === "message-id")
      ?.value?.trim();
    const body = data.payload
      ? readMessagePart(data.payload, "text/plain").join("\n") ||
        readMessagePart(data.payload, "text/html").join("\n")
      : data.snippet || "";
    receiveCommunication(
      {
        kind: "source",
        provider: "gmail",
        id: `${account}:${messageId}`,
        channelId: data.threadId || messageId,
        sentAt,
        receivedAt: new Date().toISOString(),
        url: internetMessageId
          ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#search/${encodeURIComponent(`in:anywhere rfc822msgid:${internetMessageId}`)}`
          : undefined,
        direction: "incoming",
        timeBasis: "received",
      },
      JSON.stringify({ account, headers, body }),
      Date.now() - Date.parse(sentAt) > 5 * 60_000,
    );
  }
  save({ ...cursor, value: nextCursor, updatedAt: startedAt });
}

export async function handleGmailPush(authorization: string | undefined, body: string) {
  if (!gmailMonitoringConfigured) throw new Error("Gmail push not configured.");
  if (!authorization?.startsWith("Bearer ")) throw new Error("Gmail push authentication required.");
  const ticket = await verifier.verifyIdToken({
    idToken: authorization.slice(7),
    audience: `${publicOrigin}/events/gmail`,
  });
  const claims = ticket.getPayload();
  if (!claims || claims.email !== process.env.FLORA_PUBSUB_EMAIL || claims.email_verified !== true)
    throw new Error("Gmail push identity rejected.");
  const envelope = z
    .object({
      subscription: z.literal(process.env.FLORA_GMAIL_SUBSCRIPTION),
      message: z.object({ messageId: z.string(), data: z.string().max(10000) }),
    })
    .parse(JSON.parse(body));
  const notice = z
    .object({ emailAddress: z.email(), historyId: z.string().regex(/^\d+$/) })
    .parse(JSON.parse(Buffer.from(envelope.message.data, "base64").toString("utf8")));
  await syncGmail(notice.emailAddress.toLowerCase());
}

export async function reconcileGmail() {
  if (!gmailMonitoringConfigured) return;
  let accounts;
  try {
    accounts = await getGoogleAccounts();
  } catch (error) {
    if (error instanceof GoogleLoginRequiredError) return;
    throw error;
  }
  for (const { account } of accounts) {
    try {
      await syncGmail(account);
    } catch {
      container.logger.error(
        "Gmail monitoring unavailable; check Google connection and push configuration.",
      );
    }
  }
}
