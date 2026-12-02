import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import type { OAuthStorage } from "@mastra/mcp";
import { z } from "zod";

export const resourceId = `discord:${process.env.DISCORD_OWNER_ID || "studio"}`;
export const timezone = process.env.FLORA_TIMEZONE || "America/Los_Angeles";
new Intl.DateTimeFormat("en", { timeZone: timezone });
export const databaseUrl = process.env.FLORA_DATABASE_URL || "file:./mastra.db";
if (!databaseUrl.startsWith("file:")) throw new Error("Flora requires a local SQLite database.");
const databasePath = databaseUrl.startsWith("file://")
  ? fileURLToPath(databaseUrl)
  : resolve(databaseUrl.slice(5));
mkdirSync(dirname(databasePath), { recursive: true });
const db = new DatabaseSync(databasePath);
db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
db.exec(`CREATE TABLE IF NOT EXISTS flora_state (
  kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (kind, id, owner)
)`);
db.exec(
  "CREATE TABLE IF NOT EXISTS flora_todoist_oauth (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
);
export const todoistOAuthStorage: OAuthStorage = {
  get(key) {
    const row = db.prepare("SELECT value FROM flora_todoist_oauth WHERE key=?").get(key);
    return row ? String(row.value) : undefined;
  },
  set(key, value) {
    db.prepare("INSERT OR REPLACE INTO flora_todoist_oauth (key,value) VALUES (?,?)").run(
      key,
      value,
    );
  },
  delete(key) {
    db.prepare("DELETE FROM flora_todoist_oauth WHERE key=?").run(key);
  },
};
db.exec(
  "CREATE TABLE IF NOT EXISTS flora_google_oauth (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
);
export const googleOAuthStorage = {
  accounts() {
    return db
      .prepare("SELECT key FROM flora_google_oauth WHERE key != 'tokens'")
      .all()
      .map((row) => String(row.key));
  },
  get(key: string) {
    const row = db.prepare("SELECT value FROM flora_google_oauth WHERE key=?").get(key);
    return row ? String(row.value) : undefined;
  },
  set(key: string, value: string) {
    db.prepare("INSERT OR REPLACE INTO flora_google_oauth (key,value) VALUES (?,?)").run(
      key,
      value,
    );
  },
  delete(key: string) {
    db.prepare("DELETE FROM flora_google_oauth WHERE key=?").run(key);
  },
};
db.exec(`CREATE TABLE IF NOT EXISTS flora_google_login_sessions (
  state TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at INTEGER NOT NULL
)`);
export const googleLoginSessions = {
  create(state: string, data: string, expiresAt: number) {
    db.prepare("DELETE FROM flora_google_login_sessions WHERE expires_at <= ?").run(Date.now());
    db.prepare(
      "INSERT INTO flora_google_login_sessions (state,data,expires_at) VALUES (?,?,?)",
    ).run(state, data, expiresAt);
  },
  consume(state: string) {
    const row = db
      .prepare("DELETE FROM flora_google_login_sessions WHERE state=? RETURNING data,expires_at")
      .get(state);
    return row && Number(row.expires_at) > Date.now() ? String(row.data) : undefined;
  },
};

export const questionSchema = z.object({
  kind: z.enum(["question", "approval", "google-oauth"]),
  toolCallId: z.string(),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })).default([]),
  multiple: z.boolean().default(false),
  messageId: z.string().optional(),
});
export const sourceSchema = z.object({
  kind: z.literal("source"),
  id: z.string(),
  provider: z.enum(["discord", "gmail", "messages", "findmy", "job", "background"]),
  channelId: z.string(),
  authorId: z.string().optional(),
  sentAt: z.string(),
  receivedAt: z.string(),
  editedAt: z.string().optional(),
  deletedAt: z.string().optional(),
  deletionObservedAt: z.string().optional(),
  replyTo: z.string().optional(),
  url: z.string().optional(),
  runId: z.string().optional(),
  eventId: z.string().optional(),
  jobId: z.string().optional(),
  direction: z.enum(["incoming", "outgoing"]),
  eventType: z.enum(["message", "interaction"]).optional(),
  partIndex: z.number().int().nonnegative().optional(),
  timeBasis: z.enum(["source", "received", "observed"]).optional(),
});
export type Source = z.infer<typeof sourceSchema>;
export const watchResultSchema = z.object({
  status: z.enum(["matched", "clear", "unavailable"]),
  key: z.string().max(500),
  text: z.string().max(2500),
});
export const runSchema = z.object({
  kind: z.literal("run"),
  id: z.string(),
  threadId: z.string(),
  channelId: z.string(),
  prompt: z.string(),
  origin: z.string(),
  createdAt: z.number(),
  status: z.enum(["running", "waiting", "completed", "cancelled", "failed", "interrupted"]),
  pending: questionSchema.optional(),
  queuedQuestions: z.array(questionSchema).default([]),
  statusMessageId: z.string().optional(),
  responseText: z.string().default(""),
  error: z.string().optional(),
  completedActions: z.array(z.string()).default([]),
  toolCalls: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        status: z.string(),
        approved: z.boolean().optional(),
      }),
    )
    .default([]),
  images: z.array(z.object({ path: z.string(), mediaType: z.string() })).default([]),
  approvalReason: z.string().optional(),
  source: sourceSchema.optional(),
  nativeRunIds: z.array(z.string()).default([]),
  updates: z
    .array(
      z.object({
        text: z.string(),
        status: z.enum(["sending", "sent", "uncertain"]),
        messageId: z.string().optional(),
      }),
    )
    .default([]),
  ownerMessages: z.array(z.object({ text: z.string(), source: sourceSchema })).default([]),
  silent: z.boolean().default(false),
  readOnly: z.boolean().default(false),
  jobId: z.string().optional(),
  checkResult: watchResultSchema.optional(),
});
export const jobSchema = z.object({
  kind: z.literal("job"),
  id: z.string(),
  channelId: z.string(),
  instruction: z.string(),
  nextAt: z.number(),
  cron: z.string().optional(),
  createdAt: z.number(),
  status: z.enum(["scheduled", "running", "completed", "cancelled", "failed"]),
  lastRun: z.number().optional(),
  error: z.string().optional(),
  runId: z.string().optional(),
  mode: z.enum(["prepare", "watch"]).optional(),
  source: sourceSchema.optional(),
  lastMatched: z.boolean().optional(),
  lastKey: z.string().optional(),
});
export const factSchema = z.object({
  kind: z.literal("fact"),
  id: z.string(),
  text: z.string(),
  certainty: z.enum(["stated", "tentative"]),
  source: z.string(),
  updatedAt: z.number(),
  forgotten: z.boolean().default(false),
});
export const cursorSchema = z.object({
  kind: z.literal("cursor"),
  id: z.string(),
  value: z.string(),
  generation: z.string().optional(),
  updatedAt: z.number(),
  expiresAt: z.number().optional(),
});
export const eventSchema = z.object({
  kind: z.literal("event"),
  id: z.string(),
  source: sourceSchema,
  status: z.enum([
    "pending",
    "ignored",
    "digest",
    "ready",
    "sending",
    "recording",
    "delivered",
    "failed",
  ]),
  body: z.string().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
  messageId: z.string().optional(),
  catchup: z.boolean().default(false),
  relatedSources: z.array(sourceSchema).default([]),
  messageIds: z.array(z.string()).default([]),
});
export const locationSchema = z.object({
  kind: z.literal("location"),
  id: z.string(),
  name: z.string(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().nonnegative().optional(),
  locatedAt: z.iso.datetime({ offset: true }).optional(),
  receivedAt: z.iso.datetime({ offset: true }),
  isOld: z.boolean().optional(),
});
export type Cursor = z.infer<typeof cursorSchema>;
export type IncomingEvent = z.infer<typeof eventSchema>;
export type Location = z.infer<typeof locationSchema>;
const recordSchema = z.discriminatedUnion("kind", [
  runSchema,
  jobSchema,
  factSchema,
  sourceSchema,
  cursorSchema,
  eventSchema,
  locationSchema,
]);
export type Run = z.infer<typeof runSchema>;
export type Job = z.infer<typeof jobSchema>;
export type Fact = z.infer<typeof factSchema>;
export function ownerRequest(run: Run) {
  return run.ownerMessages.length
    ? run.ownerMessages.map((message) => message.text).join("\n\n")
    : run.prompt;
}
type RecordValue = z.infer<typeof recordSchema>;

export function save(value: Run): Run;
export function save(value: Job): Job;
export function save(value: Fact): Fact;
export function save(value: Source): Source;
export function save(value: Cursor): Cursor;
export function save(value: IncomingEvent): IncomingEvent;
export function save(value: Location): Location;
export function save(value: RecordValue) {
  db.prepare("INSERT OR REPLACE INTO flora_state (kind,id,owner,data) VALUES (?,?,?,?)").run(
    value.kind,
    value.id,
    resourceId,
    JSON.stringify(value),
  );
  return value;
}

db.exec(
  "CREATE TABLE IF NOT EXISTS flora_deliveries (id TEXT PRIMARY KEY, sent_at INTEGER NOT NULL)",
);
export function wasDelivered(id: string) {
  return Boolean(db.prepare("SELECT id FROM flora_deliveries WHERE id=?").get(id));
}
export function markDelivered(id: string) {
  db.prepare("INSERT OR IGNORE INTO flora_deliveries (id,sent_at) VALUES (?,?)").run(
    id,
    Date.now(),
  );
}

function records(kind: RecordValue["kind"]) {
  return db
    .prepare("SELECT data FROM flora_state WHERE kind=? AND owner=? ORDER BY rowid DESC")
    .all(kind, resourceId)
    .map((row) => recordSchema.parse(JSON.parse(String(row.data))));
}

export function runs() {
  return records("run").filter((row) => row.kind === "run");
}
export function jobs() {
  return records("job").filter((row) => row.kind === "job");
}
export function facts() {
  return records("fact").filter((row) => row.kind === "fact");
}
export function changedFactSource(fact: Fact) {
  const id = fact.source.match(/\/channels\/@me\/\d+\/(\d+)$/)?.[1];
  const source = id ? getSource(id) : undefined;
  return source &&
    (source.deletedAt ||
      source.deletionObservedAt ||
      (source.editedAt && Date.parse(source.editedAt) > fact.updatedAt))
    ? source
    : undefined;
}
export function getRun(id: string) {
  const row = db
    .prepare("SELECT data FROM flora_state WHERE kind=? AND id=? AND owner=?")
    .get("run", id, resourceId);
  return row
    ? runSchema.parse(JSON.parse(String(row.data)))
    : runs().find((run) => run.nativeRunIds.includes(id));
}

export function getWaitingRun(threadId: string) {
  const row = db
    .prepare(
      "SELECT data FROM flora_state WHERE kind='run' AND owner=? AND json_extract(data,'$.threadId')=? AND json_extract(data,'$.status')='waiting' ORDER BY rowid DESC LIMIT 1",
    )
    .get(resourceId, threadId);
  return row ? runSchema.parse(JSON.parse(String(row.data))) : undefined;
}

export function sources() {
  return records("source").filter((row) => row.kind === "source");
}

export function getSource(id: string) {
  const row = db
    .prepare("SELECT data FROM flora_state WHERE kind='source' AND id=? AND owner=?")
    .get(id, resourceId);
  return row ? sourceSchema.parse(JSON.parse(String(row.data))) : undefined;
}
export function getCursor(id: string) {
  const row = db
    .prepare("SELECT data FROM flora_state WHERE kind='cursor' AND id=? AND owner=?")
    .get(id, resourceId);
  return row ? cursorSchema.parse(JSON.parse(String(row.data))) : undefined;
}
export function getEvent(id: string) {
  const row = db
    .prepare("SELECT data FROM flora_state WHERE kind='event' AND id=? AND owner=?")
    .get(id, resourceId);
  return row ? eventSchema.parse(JSON.parse(String(row.data))) : undefined;
}
export function events(status?: IncomingEvent["status"], limit = 100) {
  const rows = status
    ? db
        .prepare(
          "SELECT data FROM flora_state WHERE kind='event' AND owner=? AND json_extract(data,'$.status')=? ORDER BY rowid ASC LIMIT ?",
        )
        .all(resourceId, status, limit)
    : db
        .prepare(
          "SELECT data FROM flora_state WHERE kind='event' AND owner=? ORDER BY rowid DESC LIMIT ?",
        )
        .all(resourceId, limit);
  return rows.map((row) => eventSchema.parse(JSON.parse(String(row.data))));
}
export function locations() {
  return records("location").filter((row) => row.kind === "location");
}
export function getJob(id: string) {
  const row = db
    .prepare("SELECT data FROM flora_state WHERE kind=? AND id=? AND owner=?")
    .get("job", id, resourceId);
  return row ? jobSchema.parse(JSON.parse(String(row.data))) : undefined;
}
export function userContext() {
  const profile = facts()
    .map((fact) =>
      fact.forgotten
        ? `Do not infer or restore this forgotten fact from history: ${fact.text}`
        : `[${fact.id}; ${changedFactSource(fact) ? "source revised/deleted; revalidate before use" : fact.certainty}; source ${fact.source}] ${fact.text}`,
    )
    .join("\n");
  const changed = db
    .prepare(
      "SELECT data FROM flora_state WHERE kind='source' AND owner=? AND json_extract(data,'$.direction')='incoming' AND (json_extract(data,'$.editedAt') IS NOT NULL OR json_extract(data,'$.deletedAt') IS NOT NULL OR json_extract(data,'$.deletionObservedAt') IS NOT NULL)",
    )
    .all(resourceId)
    .map((row) => sourceSchema.parse(JSON.parse(String(row.data))))
    .map(
      (source) =>
        `${source.id}: ${source.deletedAt ? `deleted ${source.deletedAt}` : source.deletionObservedAt ? `deletion observed ${source.deletionObservedAt}` : `edited ${source.editedAt}`}. Re-read before using; discard unsupported older context.`,
    );
  return [profile, ...changed].filter(Boolean).join("\n");
}
