import { randomUUID } from "node:crypto";

import { container } from "@sapphire/framework";
import { CronExpressionParser } from "cron-parser";

import {
  getEvent,
  getJob,
  getRun,
  getSource,
  jobs,
  save,
  timezone,
  watchResultSchema,
  type Job,
  type Source,
} from "../state";
import { deliver } from "./delivery";
import { runTurn } from "./runtime";

const executing = new Set<string>();
function queueJobUpdate(job: Job, text: string, messageId?: string) {
  const id = `job:${job.id}:${job.nextAt}`;
  const prior = getEvent(id);
  if (prior) return prior;
  const source: Source = {
    kind: "source",
    provider: "job",
    id: job.id,
    jobId: job.id,
    channelId: job.channelId,
    sentAt: new Date(job.lastRun || job.nextAt).toISOString(),
    receivedAt: new Date().toISOString(),
    url: job.source?.url,
    direction: "incoming",
  };
  const event = save({
    kind: "event",
    id,
    source,
    status: messageId ? "recording" : "ready",
    messageId,
    summary: text,
    catchup: false,
    relatedSources: job.source ? [job.source] : [],
    messageIds: messageId ? [messageId] : [],
  });
  const delivered = messageId ? getSource(messageId) : undefined;
  if (delivered) save({ ...delivered, eventId: id });
  return event;
}

function completeJob(job: Job) {
  let current = getJob(job.id);
  if (!current || current.status === "cancelled") return;
  if (job.mode === "watch") {
    const result = watchResultSchema.parse(job.runId ? getRun(job.runId)?.checkResult : undefined);
    if (result.status === "unavailable")
      throw new Error(result.text || "Watch source unavailable.");
    if (result.status === "matched") {
      if (!result.key.trim() || !result.text.trim())
        throw new Error("Matched watch needs a change key and useful result.");
      if (!current.lastMatched || current.lastKey !== result.key) queueJobUpdate(job, result.text);
    }
    current = { ...current, lastMatched: result.status === "matched", lastKey: result.key };
  }
  return save({
    ...current,
    status: job.cron ? "scheduled" : "completed",
    nextAt: job.cron
      ? CronExpressionParser.parse(job.cron, { tz: timezone, currentDate: new Date() })
          .next()
          .getTime()
      : job.nextAt,
  });
}

function failJob(job: Job, message: string) {
  const current = getJob(job.id);
  if (!current || current.status === "cancelled") return;
  if (
    (job.mode === "watch" && (!job.runId || getRun(job.runId)?.status !== "cancelled")) ||
    (job.runId && getRun(job.runId)?.status === "interrupted")
  )
    queueJobUpdate(job, `Scheduled check unavailable: ${message.slice(0, 1500)}`);
  container.logger.error("Scheduled work failed; inspect /jobs show.");
  return save({ ...current, status: "failed", error: message });
}

async function runJob(job: Job) {
  executing.add(job.id);
  const compute = Boolean(job.cron || job.mode);
  const runId = compute ? randomUUID() : undefined;
  save({ ...job, status: "running", lastRun: Date.now(), error: undefined, runId });
  const occurrence = getJob(job.id)!;
  try {
    if (compute) {
      const instruction =
        job.mode === "watch"
          ? `Read-only scheduled condition check. No questions, writes, messages, delegation or schedules. Condition: ${job.instruction}\nPrior matched: ${job.lastMatched || false}; prior key: ${job.lastKey || "none"}. Check fresh sources. Return structured status matched/clear/unavailable, stable semantic change key (no check-time noise), and concise useful text. Missing/failed source is unavailable, never clear.`
          : job.mode === "prepare"
            ? `Owner-approved read-only preparation. No external changes or new jobs. Report unavailable context plainly.\n${job.instruction}`
            : job.instruction;
      await runTurn(instruction, randomUUID(), job.channelId, "scheduler", {
        foreground: false,
        id: runId,
        jobId: job.id,
        silent: job.mode === "watch",
        readOnly: Boolean(job.mode),
      });
      if (getRun(runId!)?.status === "waiting") return;
      if (getRun(runId!)?.status !== "completed")
        throw new Error("Scheduled occurrence did not complete.");
    } else {
      const late = Date.now() - job.nextAt > 60_000;
      const text = `${late ? "Late reminder" : "Reminder"}: ${job.instruction}\nScheduled for ${new Date(job.nextAt).toLocaleString("en-US", { timeZone: timezone })} (${timezone}).`;
      const messageId = await deliver(job.channelId, text);
      queueJobUpdate(occurrence, text, messageId);
    }
    completeJob(occurrence);
  } catch (error) {
    const current = getJob(job.id);
    if (current?.status === "cancelled") return;
    const message = error instanceof Error ? error.message : "Unknown scheduler failure";
    failJob(occurrence, message);
  } finally {
    executing.delete(job.id);
  }
}

export async function startScheduler() {
  for (const job of jobs()) {
    // Never replay an uncertain occurrence; expose it for review.
    if (job.status !== "running") continue;
    const run = job.runId ? getRun(job.runId) : undefined;
    if (run?.status === "waiting") continue;
    if (run?.status === "completed") {
      try {
        completeJob(job);
      } catch (error) {
        failJob(job, error instanceof Error ? error.message : "Scheduled work failed.");
      }
      continue;
    }
    failJob(
      job,
      "Interrupted by restart; actions or delivery may have happened. Review before retrying.",
    );
  }
  const tick = () => {
    for (const job of jobs()) {
      if (job.status !== "running" || executing.has(job.id) || !job.runId) continue;
      const run = getRun(job.runId);
      if (run?.status === "completed") {
        try {
          completeJob(job);
        } catch (error) {
          failJob(job, error instanceof Error ? error.message : "Scheduled work failed.");
        }
      } else if (run && ["failed", "interrupted", "cancelled"].includes(run.status))
        failJob(job, run.error || `Run ${run.status}.`);
    }
    for (const job of jobs())
      if (job.status === "scheduled" && job.nextAt <= Date.now() && !executing.has(job.id))
        void runJob(job);
  };
  tick();
  return setInterval(tick, 5000);
}
