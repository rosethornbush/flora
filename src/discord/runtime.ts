import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { createMessageSignal, type AgentThreadSubscription } from "@mastra/core/agent";
import { RequestContext } from "@mastra/core/request-context";
import type { ChunkType, MastraOnFinishCallbackArgs } from "@mastra/core/stream";
import type { ToolAfterHookContext, ToolHookContext } from "@mastra/core/tools";
import { container } from "@sapphire/framework";
import { z } from "zod";

import { mastra } from "../mastra";
import { memory } from "../mastra/memory";
import { browserTools } from "../mastra/tools/browser";
import { chatgptTools } from "../mastra/tools/chatgpt";
import { outlineTools } from "../mastra/tools/outline";
import { todoistTools } from "../mastra/tools/todoist";
import {
  facts,
  getRun,
  getJob,
  ownerRequest,
  resourceId,
  runs,
  save,
  userContext,
  watchResultSchema,
  type Run,
  type Source,
} from "../state";
import { deliver, editMessage, finishQuestion } from "./delivery";
import { splitReply, textMessage } from "./messages";
import { active, cancelRun, standalone } from "./run-control";

const agent = mastra.getAgent("agent");
let pending: Promise<unknown> = Promise.resolve();
let queueVersion = 0;
let currentId: string | undefined;
let queuedController: AbortController | undefined;
let profilePending = Promise.resolve();
let profileController = new AbortController();

export function stopProfileLearning() {
  profileController.abort();
  profileController = new AbortController();
  return profilePending;
}

export function enqueue<T>(task: (signal: AbortSignal) => Promise<T>) {
  const version = queueVersion;
  const result = pending.then(async () => {
    if (version !== queueVersion) return;
    const controller = new AbortController();
    queuedController = controller;
    try {
      return await task(controller.signal);
    } finally {
      if (queuedController === controller) queuedController = undefined;
    }
  });
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
let conversation: ReturnType<typeof memory.createThread> | undefined;
export async function getDmConversation() {
  if (conversation) return conversation;
  conversation = resolveDmConversation();
  try {
    return await conversation;
  } catch (error) {
    conversation = undefined;
    throw error;
  }
}
async function resolveDmConversation() {
  const { threads } = await memory.listThreads({
    filter: { resourceId, metadata: { source: "discord-dm" } },
    orderBy: { field: "createdAt", direction: "DESC" },
    perPage: 1,
  });
  return (
    threads[0] ||
    memory.createThread({
      threadId: randomUUID(),
      resourceId,
      metadata: { source: "discord-dm" },
    })
  );
}
export async function stopCurrent() {
  for (const controller of standalone) controller.abort();
  queueVersion++;
  queuedController?.abort();
  void stopProfileLearning();
  if (currentId) await cancelRun(currentId);
  for (const run of runs().filter(
    (item) => item.status === "waiting" && item.origin !== "scheduler",
  ))
    await cancelRun(run.id);
}
export async function submitMessage(
  prompt: string,
  images: Run["images"],
  source: Source,
  ownerText = prompt,
) {
  const thread = await getDmConversation();
  const previous = currentId
    ? getRun(currentId)
    : runs().find((run) => run.status === "waiting" && run.threadId === thread.id);
  let completedActions: Run["completedActions"] = [];
  if (previous?.status === "waiting") {
    await cancelRun(previous.id);
    completedActions = previous.completedActions;
    prompt = `Earlier owner request:\n${previous.prompt}\n\nNew owner message (${source.sentAt}):\n${prompt}\n\nCompleted actions; do not repeat:\n${completedActions.join("\n")}`;
  }
  const live = previous ? active.get(previous.id) : undefined;
  if (previous && live) {
    await live.ready;
    if (live.accepting && previous.channelId === source.channelId) {
      const files = await Promise.all(
        images.map(async (image) => ({
          type: "file" as const,
          data: await readFile(image.path),
          mediaType: image.mediaType,
        })),
      );
      const input = createMessageSignal(
        {
          contents: [{ type: "text", text: prompt }, ...files],
          attributes: {
            source: "discord",
            messageId: source.id,
            channelId: source.channelId,
            sentAt: source.sentAt,
            replyTo: source.replyTo,
          },
        },
        { id: `discord:${source.id}`, createdAt: source.sentAt },
      );
      live.inputs.add(input.id);
      const accepted = await agent.sendSignal(input, {
        resourceId,
        threadId: thread.id,
        runId: previous.id,
        ifIdle: { behavior: "discard" },
      }).accepted;
      if (accepted.action === "deliver") {
        const latest = getRun(previous.id)!;
        save({
          ...latest,
          prompt: `${latest.prompt}\n\nOwner follow-up (${source.sentAt}, ${source.url}):\n${prompt}`,
          images: [...latest.images, ...images],
          ownerMessages: [...latest.ownerMessages, { text: ownerText, source }],
        });
        save({ ...source, runId: previous.id });
        return;
      }
      live.inputs.delete(input.id);
    }
    await live.finished;
  }
  const id = randomUUID();
  save({ ...source, runId: id });
  void runTurn(prompt, thread.id, source.channelId, source.url || "discord", {
    images,
    source,
    id,
    completedActions,
    ownerText,
  }).catch((error) => container.logger.error(error));
  await active.get(id)?.ready;
}

export async function runTurn(
  prompt: string,
  threadId: string,
  channelId: string,
  origin: string,
  {
    images = [],
    completedActions = [],
    id = randomUUID(),
    foreground = true,
    source,
    ownerText = prompt,
    silent = false,
    readOnly = false,
    jobId,
  }: {
    images?: Run["images"];
    completedActions?: Run["completedActions"];
    id?: string;
    foreground?: boolean;
    source?: Source;
    ownerText?: string;
    silent?: boolean;
    readOnly?: boolean;
    jobId?: string;
  } = {},
) {
  const run: Run = {
    kind: "run",
    id,
    threadId,
    channelId,
    prompt,
    origin,
    images,
    createdAt: Date.now(),
    status: "running",
    completedActions,
    toolCalls: [],
    queuedQuestions: [],
    responseText: "",
    source,
    nativeRunIds: [],
    updates: [],
    ownerMessages: source ? [{ text: ownerText, source }] : [],
    silent,
    readOnly,
    jobId,
  };
  save(run);
  return execute(run, undefined, foreground);
}

export async function answerRun(
  id: string,
  answer: string | string[] | boolean,
  toolCallId?: string,
  source?: Source,
) {
  return enqueue((signal) => resumeAnswer(id, answer, signal, toolCallId, source));
}

export async function resumeGoogleRuns(channelId: string) {
  return enqueue(async (signal) => {
    const waiting = runs().flatMap((run) =>
      run.status === "waiting" && run.channelId === channelId
        ? [run.pending, ...run.queuedQuestions]
            .filter((question) => question?.kind === "google-oauth")
            .map((question) => ({ id: run.id, toolCallId: question!.toolCallId }))
        : [],
    );
    for (const question of waiting) {
      if (signal.aborted) return;
      const run = getRun(question.id);
      if (
        run?.status !== "waiting" ||
        ![run.pending, ...run.queuedQuestions].some(
          (pending) => pending?.toolCallId === question.toolCallId,
        )
      )
        continue;
      await resumeAnswer(question.id, "Google connected.", signal, question.toolCallId);
    }
  });
}

export async function resumeAnswer(
  id: string,
  answer: string | string[] | boolean,
  signal?: AbortSignal,
  toolCallId?: string,
  source?: Source,
) {
  // A visible prompt can arrive before Mastra finishes persisting its suspended snapshot.
  await active.get(id)?.finished;
  if (signal?.aborted) return "Stopped.";
  const stored = getRun(id);
  if (!stored?.pending || stored.status !== "waiting")
    throw new Error("This question is no longer active.");
  const questions = [stored.pending, ...stored.queuedQuestions];
  const selected = toolCallId
    ? questions.find((question) => question.toolCallId === toolCallId)
    : stored.pending;
  if (!selected) throw new Error("This question is no longer active.");
  const run = { ...stored, pending: selected };
  const approval = run.pending.kind === "approval";
  if (approval && !(answer === true || answer === false))
    throw new Error("Use the approval buttons.");
  if (!approval && (answer === true || answer === false))
    throw new Error("Supply a question answer.");
  if (source) {
    save({ ...source, runId: run.id });
    run.ownerMessages = [
      ...run.ownerMessages,
      {
        text: approval
          ? `Owner ${answer ? "approved" : "declined"} ONLY tool call ${selected.toolCallId}; no standing permission.`
          : Array.isArray(answer)
            ? answer.join(", ")
            : String(answer),
        source,
      },
    ];
  }
  await finishQuestion(run.channelId, run.pending, true);
  if (signal?.aborted || getRun(id)?.status === "cancelled") return "Stopped.";
  const remaining = questions.filter((question) => question !== selected);
  save({ ...run, status: "running", pending: remaining[0], queuedQuestions: remaining.slice(1) });
  void execute(run, answer, run.origin !== "scheduler").catch((error) =>
    container.logger.error(error),
  );
  await active.get(id)?.ready;
}

async function execute(run: Run, answer?: string | string[] | boolean, foreground = true) {
  const controller = new AbortController();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let ready!: () => void;
  const live = {
    controller,
    finished,
    ready: new Promise<void>((resolve) => {
      ready = resolve;
    }),
    accepting: true,
    inputs: new Set<string>(),
  };
  active.set(run.id, live);
  if (foreground) currentId = run.id;
  const requestContext = new RequestContext();
  for (const [key, value] of Object.entries({
    resourceId,
    request: ownerRequest(run),
    origin: run.origin,
    channelId: run.channelId,
    runId: run.id,
    source: run.ownerMessages.at(-1)?.source || run.source,
  }))
    requestContext.set(key, value);
  const options = {
    runId: run.id,
    memory: {
      thread: run.threadId,
      resource: resourceId,
      options: {
        workingMemory: { enabled: true, scope: "resource" as const, agentManaged: !run.readOnly },
      },
    },
    requestContext,
    abortSignal: AbortSignal.any([controller.signal, AbortSignal.timeout(600_000)]),
    onFinish: (output: MastraOnFinishCallbackArgs<unknown>) => {
      finalOutput = output;
    },
    hooks: {
      beforeToolCall: ({ toolName, input }: ToolHookContext) => {
        const latest = getRun(run.id)!;
        requestContext.set("request", ownerRequest(latest));
        if (latest.status === "cancelled") throw new Error("Owner stopped this work.");
        if (!run.readOnly) return;
        const remote = chatgptTools[toolName] || outlineTools[toolName] || todoistTools[toolName];
        const action = z.object({ action: z.string() }).safeParse(input);
        const allowed =
          [
            "search_tools",
            "web_search",
            "weather",
            "directions",
            "gmail_search",
            "gmail_read",
            "google_accounts",
            "read_discord",
            "read_messages",
            "read_notifications",
          ].includes(toolName) ||
          (toolName === "google_calendar" &&
            action.success &&
            ["calendars", "list", "get"].includes(action.data.action)) ||
          (toolName === "device_context" && action.success && action.data.action === "show") ||
          (toolName === "profile" && action.success && action.data.action === "show") ||
          (toolName === "manage_jobs" && action.success && action.data.action === "list") ||
          Boolean(browserTools[toolName]) ||
          (remote?.mcp?.annotations?.readOnlyHint === true &&
            remote.mcp.annotations.destructiveHint !== true);
        if (!allowed)
          throw new Error(
            "Scheduled preparation is read-only; report unavailable rather than changing accounts, sending messages or creating work.",
          );
      },
      afterToolCall: ({ toolName, input, output, error }: ToolAfterHookContext) => {
        if (error !== undefined || output === undefined) return;
        if (z.object({ isError: z.literal(true) }).safeParse(output).success) return;
        const remoteTool =
          chatgptTools[toolName] || outlineTools[toolName] || todoistTools[toolName];
        const action = z.object({ action: z.string() }).safeParse(input);
        const mutates =
          (toolName === "google_calendar" &&
            action.success &&
            ["create", "update", "delete"].includes(action.data.action)) ||
          (toolName === "manage_jobs" && action.success && action.data.action !== "list") ||
          (toolName === "profile" && action.success && action.data.action !== "show") ||
          (remoteTool &&
            (remoteTool.mcp?.annotations?.readOnlyHint !== true ||
              remoteTool.mcp?.annotations?.destructiveHint === true));
        if (!mutates) return;
        const completed = JSON.stringify(
          { tool: toolName, args: input, result: output },
          (key, value) => (key === "__mastraMetadata" || key === "_meta" ? undefined : value),
        );
        const latest = getRun(run.id);
        if (latest && !latest.completedActions.includes(completed))
          save({ ...latest, completedActions: [...latest.completedActions, completed] });
      },
    },
  };
  let finalOutput: MastraOnFinishCallbackArgs<unknown> | undefined;
  let subscription: AgentThreadSubscription | undefined;
  const calls = new Map<string, Run["toolCalls"][number]>(
    run.toolCalls.map((call) => [call.id, call]),
  );
  if (answer !== undefined && run.pending) {
    const call = calls.get(run.pending.toolCallId);
    if (call) {
      call.status = answer === false ? "Declined" : "Running";
      if (run.pending.kind === "approval") call.approved = answer === true;
    }
  }
  let phase = "Running";
  let progressId = run.statusMessageId;
  let responseText = run.responseText;
  let finalDisplayed = false;
  let lastProgress = "";
  let progressPending: Promise<unknown> = Promise.resolve();
  const renderToolCalls = (visibleCalls: Run["toolCalls"]): string =>
    visibleCalls
      .map(
        (call) =>
          `-# ${call.status === "Done" ? "" : `${call.status}: `}\`${call.label}\`${call.approved === undefined ? "" : call.approved ? " (approved)" : " (declined)"}`,
      )
      .join("\n");
  const updateProgress = () => {
    if (run.silent) return progressPending;
    const text = renderToolCalls([...calls.values()].slice(-8));
    if (finalDisplayed || !text || text === lastProgress) return progressPending;
    lastProgress = text;
    progressPending = progressPending
      .then(async () => {
        const preview = text.slice(-3500);
        const channel = await container.client.channels.fetch(run.channelId);
        if (!channel?.isSendable()) throw new Error("Discord channel is unavailable.");
        const message = textMessage(preview);
        if (progressId) return channel.messages.edit(progressId, message);
        const sent = await channel.send(message);
        progressId = sent.id;
        save({
          kind: "source",
          provider: "discord",
          id: sent.id,
          channelId: run.channelId,
          authorId: sent.author.id,
          sentAt: sent.createdAt.toISOString(),
          receivedAt: new Date().toISOString(),
          url: sent.url,
          runId: run.id,
          direction: "outgoing",
        });
        const latest = getRun(run.id);
        if (latest) save({ ...latest, statusMessageId: progressId });
      })
      .catch((error) => container.logger.error(error));
    return progressPending;
  };
  const typing = async () => {
    if (run.silent) return;
    const channel = await container.client.channels.fetch(run.channelId);
    if (channel?.isSendable()) await channel.sendTyping();
  };
  const typingTimer = setInterval(
    () => void typing().catch((error) => container.logger.error(error)),
    8000,
  );
  const onChunk = async (chunk: ChunkType<unknown>) => {
    if (controller.signal.aborted) return;
    const userInput = z
      .object({ type: z.literal("data-user-message"), data: z.object({ id: z.string() }) })
      .safeParse(chunk);
    if (userInput.success) {
      live.inputs.delete(userInput.data.data.id);
      return;
    }
    if (chunk.runId && chunk.runId !== run.id) {
      const latest = getRun(run.id)!;
      if (!latest.nativeRunIds.includes(chunk.runId))
        save({ ...latest, nativeRunIds: [...latest.nativeRunIds, chunk.runId] });
    }
    if (chunk.type === "tool-call-input-streaming-start" && chunk.payload.providerExecuted) {
      const { toolCallId, toolName } = chunk.payload;
      calls.set(toolCallId, { id: toolCallId, label: `${toolName}(…)`, status: "Running" });
      const latest = getRun(run.id);
      if (latest) save({ ...latest, toolCalls: [...calls.values()] });
      await updateProgress();
      return;
    }
    if (
      chunk.type === "tool-call" ||
      chunk.type === "tool-result" ||
      chunk.type === "tool-error" ||
      chunk.type === "tool-output-denied" ||
      chunk.type === "tool-call-approval" ||
      chunk.type === "tool-call-suspended" ||
      chunk.type === "tool-call-resumed"
    ) {
      const { toolCallId, toolName, args } = chunk.payload;
      const preview = JSON.stringify(args ?? {}, (key, value) =>
        key === "__mastraMetadata" ? undefined : value,
      );
      const label =
        (chunk.type === "tool-call" ? undefined : calls.get(toolCallId)?.label) ||
        `${toolName}(${preview.length > 250 ? preview.slice(0, 250) + "..." : preview})`.replaceAll(
          "`",
          "'",
        );
      let status = "Done";
      if (chunk.type === "tool-call" || chunk.type === "tool-call-resumed") status = "Running";
      else if (
        chunk.type === "tool-error" ||
        (chunk.type === "tool-result" && chunk.payload.isError)
      )
        status = "Failed";
      else if (chunk.type === "tool-output-denied") status = "Declined";
      else if (chunk.type === "tool-call-approval") status = "Awaiting approval";
      else if (chunk.type === "tool-call-suspended") status = "Awaiting answer";
      calls.set(toolCallId, { ...calls.get(toolCallId), id: toolCallId, label, status });
      const latest = getRun(run.id);
      if (latest) save({ ...latest, toolCalls: [...calls.values()] });
      await updateProgress();
    }
    if (chunk.type !== "tool-call-approval" && chunk.type !== "tool-call-suspended") return;
    const payload = z
      .object({
        toolCallId: z.string(),
        toolName: z.string().optional(),
        args: z.unknown().optional(),
        suspendPayload: z.unknown().optional(),
      })
      .parse(chunk.payload);
    const approval = chunk.type === "tool-call-approval";
    const proposed = approval
      ? JSON.stringify(payload.args ?? {}, (key, value) =>
          key === "__mastraMetadata" ? undefined : value,
        ).replaceAll("`", "'")
      : "";
    const question = approval
      ? undefined
      : z
          .object({
            question: z.string(),
            options: z
              .array(z.object({ label: z.string(), description: z.string().optional() }))
              .optional(),
            selectionMode: z.string().optional(),
            googleOAuth: z.boolean().optional(),
          })
          .parse(payload.suspendPayload);
    const latest = getRun(run.id);
    if (!latest || latest.status === "cancelled") return;
    const decision: NonNullable<Run["pending"]> = {
      kind: approval ? "approval" : question?.googleOAuth ? "google-oauth" : "question",
      toolCallId: payload.toolCallId,
      question: approval
        ? `**Approve action?**\n\`${payload.toolName}(${proposed})\`\n\n-# ${latest.approvalReason || "Owner approval required."}`
        : question!.question,
      options: question?.options || [],
      multiple: question?.selectionMode === "multi_select",
    };
    const questions = [...(latest.pending ? [latest.pending] : []), ...latest.queuedQuestions];
    if (questions.some((item) => item.toolCallId === decision.toolCallId)) return;
    questions.push(decision);
    const waiting = save({
      ...latest,
      status: "waiting",
      pending: questions[0],
      queuedQuestions: questions.slice(1),
    });
    const messageId = await deliver(run.channelId, "", { ...waiting, pending: decision });
    const current = getRun(run.id);
    if (current?.status === "waiting") {
      const updated = [current.pending!, ...current.queuedQuestions].map((item) =>
        item.toolCallId === decision.toolCallId ? { ...item, messageId } : item,
      );
      save({ ...current, pending: updated[0], queuedQuestions: updated.slice(1) });
    }
  };
  try {
    if (foreground)
      subscription = await agent.subscribeToThread({ resourceId, threadId: run.threadId });
    options.abortSignal.addEventListener(
      "abort",
      () => {
        subscription?.abort({ clearPendingSignals: true });
        subscription?.unsubscribe();
      },
      { once: true },
    );
    await updateProgress();
    await typing();
    const files = await Promise.all(
      run.images.map(async (image) => ({
        type: "file" as const,
        data: await readFile(image.path),
        mediaType: image.mediaType,
      })),
    );
    const input = createMessageSignal(
      {
        contents: [{ type: "text", text: run.prompt }, ...files],
        attributes: {
          source: run.origin,
          channelId: run.channelId,
          sentAt: run.source?.sentAt || new Date(run.createdAt).toISOString(),
          messageId: run.source?.id,
          replyTo: run.source?.replyTo,
        },
      },
      {
        id: run.source ? `discord:${run.source.id}` : randomUUID(),
        createdAt: run.source?.sentAt || new Date(run.createdAt),
      },
    );
    let stream;
    const watch = run.jobId ? getJob(run.jobId)?.mode === "watch" : false;
    if (answer === undefined)
      stream = watch
        ? await agent.stream(input, { ...options, structuredOutput: { schema: watchResultSchema } })
        : await agent.stream(input, options);
    else if (run.pending?.kind !== "approval")
      stream = watch
        ? await agent.resumeStream(answer, {
            ...options,
            toolCallId: run.pending?.toolCallId,
            structuredOutput: { schema: watchResultSchema },
          })
        : await agent.resumeStream(answer, {
            ...options,
            toolCallId: run.pending?.toolCallId,
          });
    else if (answer === true)
      stream = await agent.approveToolCall({ ...options, toolCallId: run.pending.toolCallId });
    else
      stream = await agent.declineToolCall({
        ...options,
        toolCallId: run.pending.toolCallId,
        reason: "Owner declined this action.",
      });
    ready();
    for await (const chunk of subscription?.stream || stream.fullStream) {
      const owner = chunk.runId ? getRun(chunk.runId) : undefined;
      if (owner && owner.id !== run.id) continue;
      await onChunk(chunk);
      if (chunk.type === "error") throw new Error(String(chunk.payload.error));
      if (getRun(run.id)?.pending || (chunk.type === "finish" && live.inputs.size === 0)) {
        live.accepting = false;
        break;
      }
    }
    const result = finalOutput || (await stream.getFullOutput());
    if (result.error) throw new Error(String(result.error));
    if (controller.signal.aborted || getRun(run.id)?.status === "cancelled") return "Stopped.";
    if (result.finishReason === "suspended" || getRun(run.id)?.pending) {
      save({ ...(getRun(run.id) || run), status: "waiting", responseText });
      return "Waiting for your answer.";
    }
    const latest = getRun(run.id) || run;
    const finalStep = result.steps.at(-1);
    responseText = finalStep?.text.trim() || "No text response returned.";
    const checkResult = watch ? watchResultSchema.parse(result.object) : undefined;
    for (const source of finalStep?.sources || []) {
      if (
        source.payload.sourceType !== "url" ||
        !source.payload.url ||
        responseText.includes(source.payload.url)
      )
        continue;
      responseText += `\n[${source.payload.title.replace(/[[\]]/g, "") || source.payload.url}](<${source.payload.url}>)`;
    }
    save({
      ...latest,
      status: "completed",
      pending: undefined,
      queuedQuestions: [],
      responseText,
      checkResult,
    });
    const text = [responseText, renderToolCalls([...calls.values()])].filter(Boolean).join("\n\n");
    finalDisplayed = true;
    clearInterval(typingTimer);
    await progressPending;
    const [first, ...rest] = splitReply(text);
    if (!run.silent) {
      if (progressId) await editMessage(run.channelId, progressId, first);
      else await deliver(run.channelId, first, undefined, run.id);
      for (const part of rest) await deliver(run.channelId, part, undefined, run.id);
    }
    if (foreground) {
      const signal = AbortSignal.any([controller.signal, profileController.signal]);
      profilePending = profilePending.then(() => learnProfile(getRun(run.id) || run, signal));
    }
    return text;
  } catch (error) {
    if (controller.signal.aborted || getRun(run.id)?.status === "cancelled") return "Stopped.";
    const message = error instanceof Error ? error.message : "Unknown failure";
    save({
      ...(getRun(run.id) || run),
      status: "failed",
      pending: undefined,
      queuedQuestions: [],
      error: message,
    });
    if (!run.silent)
      await deliver(
        run.channelId,
        `Could not finish: ${message.slice(0, 1500)}`,
        undefined,
        run.id,
      );
    throw error;
  } finally {
    live.accepting = false;
    ready();
    subscription?.unsubscribe();
    clearInterval(typingTimer);
    const status = getRun(run.id)?.status;
    phase = "Failed";
    if (status === "completed") phase = "Done";
    else if (status === "waiting") phase = "Paused";
    else if (status === "cancelled" || controller.signal.aborted) {
      phase = "Stopped";
    }
    for (const call of calls.values()) if (call.status === "Running") call.status = phase;
    const latest = getRun(run.id);
    if (latest) save({ ...latest, toolCalls: [...calls.values()] });
    await updateProgress();
    active.delete(run.id);
    finish();
    if (currentId === run.id) currentId = undefined;
  }
}

async function learnProfile(run: Run, signal: AbortSignal) {
  if (signal.aborted) return;
  try {
    const messages = run.ownerMessages.length
      ? run.ownerMessages.map((message) => ({
          id: message.source.id,
          text: message.text,
          sentAt: message.source.sentAt,
          url: message.source.url || run.origin,
        }))
      : [
          {
            id: run.id,
            text: run.prompt,
            sentAt: new Date(run.createdAt).toISOString(),
            url: run.origin,
          },
        ];
    const result = await mastra
      .getAgent("modeller")
      .generate(JSON.stringify({ messages, existingProfile: userContext() }), {
        maxSteps: 1,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
    const extracted = z
      .object({
        facts: z
          .array(
            z.object({
              text: z.string().min(1).max(1000),
              certainty: z.literal("stated"),
              sourceId: z.string(),
            }),
          )
          .max(3),
      })
      .parse(JSON.parse(result.text));
    signal.throwIfAborted();
    const added: string[] = [];
    for (const fact of extracted.facts) {
      const source = messages.find((message) => message.id === fact.sourceId);
      if (!source) throw new Error("Profile extraction returned an unknown source.");
      if (facts().some((item) => item.text.toLowerCase() === fact.text.toLowerCase())) continue;
      save({
        kind: "fact",
        id: randomUUID(),
        text: fact.text,
        certainty: fact.certainty,
        source: source.url,
        updatedAt: Date.now(),
        forgotten: false,
      });
      added.push(`[${fact.certainty}] ${fact.text}`);
    }
    if (added.length)
      await deliver(
        run.channelId,
        `Remembered:\n${added.join("\n")}\nYou can ask me to correct or forget these.`,
      );
  } catch (error) {
    if (!signal.aborted) console.error("User profile extraction failed.", error);
  }
}

export function recoverForeground() {
  for (const run of runs())
    if (run.status === "running")
      save({
        ...run,
        status: "interrupted",
        error:
          "Bot restarted before this turn finished. Ask to retry; completed actions were retained.",
      });
}
