import { randomUUID } from "node:crypto";

import { createTool } from "@mastra/core/tools";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";

import { cancelJob } from "../../discord/run-control";
import {
  changedFactSource,
  facts,
  getJob,
  getRun,
  jobs,
  resourceId,
  save,
  timezone,
} from "../../state";
import { needsApproval } from "../agents/judge";

export const trustedContext = z.object({
  resourceId: z.literal(resourceId),
  request: z.string(),
  origin: z.string(),
  channelId: z.string().regex(/^\d{17,20}$/),
  runId: z.uuid(),
});
const jobInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({
    action: z.literal("remind"),
    when: z.iso.datetime({ offset: true }),
    instruction: z.string().min(1).max(2000),
  }),
  z.object({
    action: z.literal("schedule"),
    cron: z.string().min(1).max(100),
    instruction: z.string().min(1).max(2000),
  }),
  z.object({
    action: z.literal("prepare"),
    when: z.iso.datetime({ offset: true }),
    instruction: z.string().min(1).max(2000),
  }),
  z.object({
    action: z.literal("watch"),
    cron: z.string().min(1).max(100),
    instruction: z.string().min(1).max(2000),
  }),
  z.object({ action: z.literal("cancel"), id: z.string().min(1).max(100) }),
]);
export const manageJobs = createTool({
  id: "manage_jobs",
  description: `Owner-approved reminders/preparation/watches. remind: stored text at absolute ISO+offset; prepare: one-time fresh read-only work at when; schedule: recurring briefing, five-field cron ${timezone}; watch: same cron plus instruction defining condition and meaningful change, silent until newly matched. Confirm real time/interval + ID; never infer scheduling consent from habits. No external writes from preparation/watches.`,
  inputSchema: jobInput,
  requestContextSchema: trustedContext,
  requireApproval: async (input, context) => {
    if (input.action === "list") return false;
    const trusted = trustedContext.parse(context?.requestContext);
    return needsApproval("manage_jobs", JSON.stringify(input), trusted.request, trusted.runId);
  },
  execute: async (input, context) => {
    const trusted = trustedContext.parse(context.requestContext.all);
    context.abortSignal?.throwIfAborted();
    if (input.action === "list") return jobs();
    if (input.action === "cancel") return cancelJob(input.id);
    if (
      (input.action === "schedule" || input.action === "watch") &&
      input.cron.trim().split(/\s+/).length !== 5
    )
      throw new Error("Use five-field cron.");
    const nextAt =
      input.action === "remind" || input.action === "prepare"
        ? Date.parse(input.when)
        : CronExpressionParser.parse(input.cron, { tz: timezone }).next().getTime();
    if (nextAt <= Date.now()) throw new Error("Reminder time must be in the future.");
    const id = context.agent?.toolCallId || randomUUID();
    const prior = getJob(id);
    if (prior) return prior;
    const job = save({
      kind: "job",
      id,
      channelId: trusted.channelId,
      instruction: input.instruction,
      nextAt,
      cron: input.action === "schedule" || input.action === "watch" ? input.cron : undefined,
      mode: input.action === "watch" ? "watch" : input.action === "remind" ? undefined : "prepare",
      source: getRun(trusted.runId)?.ownerMessages.at(-1)?.source,
      createdAt: Date.now(),
      status: "scheduled",
    });
    return job;
  },
});
const profileInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("show") }),
  z.object({ action: z.literal("remember"), text: z.string().min(1).max(1000) }),
  z.object({
    action: z.literal("correct"),
    id: z.string().min(1),
    text: z.string().min(1).max(1000),
  }),
  z.object({ action: z.literal("forget"), id: z.string().min(1) }),
]);
export const profile = createTool({
  id: "profile",
  description:
    "Show/remember/correct/forget owner profile facts. Show IDs + sources. Corrections outrank inference. Forget suppresses fact; chat history remains.",
  inputSchema: profileInput,
  requestContextSchema: trustedContext,
  execute: async (input, context) => {
    const trusted = trustedContext.parse(context.requestContext.all);
    context.abortSignal?.throwIfAborted();
    if (input.action === "show")
      return facts()
        .filter((fact) => !fact.forgotten)
        .map((fact) => ({
          ...fact,
          changedSource: changedFactSource(fact),
        }));
    const existing =
      input.action === "remember"
        ? facts().find((fact) => fact.text.toLowerCase() === input.text.toLowerCase())
        : facts().find((fact) => fact.id === input.id);
    if (input.action !== "remember" && !existing) throw new Error("Fact not found.");
    const fact = save({
      kind: "fact",
      id: existing?.id || randomUUID(),
      text: input.action === "forget" ? existing!.text : input.text,
      certainty: "stated",
      source: getRun(trusted.runId)?.ownerMessages.at(-1)?.source.url || trusted.origin,
      updatedAt: Date.now(),
      forgotten: input.action === "forget",
    });
    return {
      fact,
      message:
        input.action === "forget"
          ? "Forgotten from profile; chat history is retained."
          : "Profile saved. You can correct or forget it.",
    };
  },
});
