import { execFile, spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { z } from "zod";

import { macChatSchema, macMessageSchema } from "./protocol";

if (process.platform !== "darwin") throw new Error("Flora Mac companion requires macOS.");
const token = Buffer.from(z.string().min(32).parse(process.env.FLORA_MAC_TOKEN));
const port = z.coerce
  .number()
  .int()
  .min(1)
  .max(65535)
  .parse(process.env.FLORA_MAC_PORT || "8765");
const binary = process.env.FLORA_IMSG_PATH || "imsg";
const database = join(homedir(), "Library/Messages/chat.db");
const children = new Set<ReturnType<typeof spawn>>();
const generation = async () => {
  const info = await stat(database);
  return `${info.dev}:${info.ino}:${info.birthtimeMs}`;
};

const server = createServer({ maxHeaderSize: 8192 }, (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "application/json");
  const supplied = Buffer.from(
    request.headers.authorization?.startsWith("Bearer ")
      ? request.headers.authorization.slice(7)
      : "",
  );
  if (supplied.length !== token.length || !timingSafeEqual(supplied, token)) {
    response.writeHead(401).end('{"error":"Unauthorized"}');
    return;
  }
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  const url = new URL(request.url || "/", "http://localhost");
  void (async () => {
    let child: ReturnType<typeof spawn> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      if (url.pathname === "/v1/status") {
        await promisify(execFile)(binary, ["chats", "--json", "--limit", "1"], {
          timeout: 10_000,
          maxBuffer: 1_000_000,
        });
        response.end(JSON.stringify({ available: true, generation: await generation() }));
        return;
      }
      if (url.pathname === "/v1/chats" || url.pathname === "/v1/messages") {
        const input = z
          .object({
            chatId: z.coerce.number().int().positive().safe().optional(),
            limit: z.coerce.number().int().min(1).max(100).default(25),
            before: z.iso.datetime({ offset: true }).optional(),
          })
          .strict()
          .parse(Object.fromEntries(url.searchParams));
        const args =
          url.pathname === "/v1/chats"
            ? ["chats", "--json", "--limit", String(input.limit)]
            : [
                "history",
                "--json",
                "--limit",
                String(input.limit),
                "--chat-id",
                String(z.number().int().positive().parse(input.chatId)),
              ];
        if (url.pathname === "/v1/messages" && input.before) args.push("--end", input.before);
        const { stdout } = await promisify(execFile)(binary, args, {
          timeout: 15_000,
          maxBuffer: 4_000_000,
        });
        const rows = stdout.trim()
          ? stdout
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
          : [];
        response.end(
          JSON.stringify(
            url.pathname === "/v1/chats"
              ? z.array(macChatSchema).parse(rows)
              : z.array(macMessageSchema).parse(rows),
          ),
        );
        return;
      }
      if (url.pathname !== "/v1/events") {
        response.writeHead(404).end();
        return;
      }
      const input = z
        .object({
          after: z.coerce.number().int().nonnegative().safe().optional(),
          generation: z.string().optional(),
        })
        .strict()
        .parse(Object.fromEntries(url.searchParams));
      const currentGeneration = await generation();
      const db = new DatabaseSync(database, { readOnly: true });
      let tail: number;
      try {
        tail = z
          .number()
          .int()
          .nonnegative()
          .safe()
          .parse(db.prepare("SELECT coalesce(max(ROWID),0) AS cursor FROM message").get()?.cursor);
      } finally {
        db.close();
      }
      const reset = input.generation !== undefined && input.generation !== currentGeneration;
      const cursor = input.after !== undefined && !reset ? input.after : tail;
      response.setHeader("Content-Type", "application/x-ndjson");
      response.flushHeaders();
      response.write(
        JSON.stringify({ type: "baseline", cursor, generation: currentGeneration, reset }) + "\n",
      );
      child = spawn(binary, ["rpc"], { stdio: ["pipe", "pipe", "pipe"] });
      children.add(child);
      const running = child;
      const exited = new Promise<void>((resolve, reject) => {
        running.once("error", reject);
        running.once("exit", (code) =>
          code === 0 ? resolve() : reject(new Error("Messages watcher unavailable.")),
        );
      });
      void exited.catch(() => {
        if (!response.writableEnded && !response.destroyed)
          response.end('{"type":"unavailable"}\n');
      });
      running.stderr?.resume();
      response.once("close", () => running.kill());
      running.stdin!.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "watch",
          method: "watch.subscribe",
          params: { since_rowid: cursor === 0 ? -1 : cursor, attachments: false },
        }) + "\n",
      );
      heartbeat = setInterval(() => {
        void generation()
          .then((value) => {
            if (value !== currentGeneration) {
              response.end('{"type":"unavailable"}\n');
              running.kill();
            } else response.write('{"type":"heartbeat"}\n');
          })
          .catch(() => {
            response.end('{"type":"unavailable"}\n');
            running.kill();
          });
      }, 15000);
      for await (const line of createInterface({ input: running.stdout! })) {
        if (response.destroyed || response.writableEnded) break;
        if (line.length > 2_000_000) throw new Error("Messages frame too large.");
        const envelope = z
          .object({
            method: z.string().optional(),
            params: z
              .object({
                message: macMessageSchema.optional(),
                resume_after_rowid: z.number().optional(),
              })
              .optional(),
            error: z.object({ code: z.number() }).optional(),
          })
          .parse(JSON.parse(line));
        if (envelope.error) throw new Error("Messages read permission or watcher unavailable.");
        if (envelope.method === "message") {
          const message = macMessageSchema.parse(envelope.params?.message);
          if (!response.write(JSON.stringify({ type: "message", message }) + "\n"))
            await new Promise<void>((resolve) => {
              const finish = () => {
                response.off("drain", finish);
                response.off("close", finish);
                resolve();
              };
              response.once("drain", finish);
              response.once("close", finish);
            });
        } else if (envelope.method === "watch.overflow") {
          response.write(
            JSON.stringify({
              type: "overflow",
              cursor: z
                .number()
                .int()
                .nonnegative()
                .safe()
                .parse(envelope.params?.resume_after_rowid),
            }) + "\n",
          );
          break;
        }
      }
      running.kill();
      await exited;
      response.end();
    } catch {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) response.end('{"type":"unavailable"}\n');
      else
        response
          .writeHead(503)
          .end(
            '{"available":false,"error":"Messages unavailable; check imsg and Full Disk Access."}',
          );
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      if (child) {
        children.delete(child);
        child.kill();
      }
    }
  })();
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.listen(port, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    for (const child of children) child.kill();
    server.close();
  });
