import type { BackgroundTask } from "@mastra/core/background-tasks";
import { container } from "@sapphire/framework";
import { z } from "zod";

import { mastra } from "../mastra";
import { getEvent, getRun, resourceId, save, wasDelivered } from "../state";

const backgroundEventSchema = z.object({
  type: z.string(),
  payload: z.object({ taskId: z.string() }),
});

export function startBackgroundDelivery() {
  const manager = mastra.backgroundTaskManager;
  if (!manager) throw new Error("Background manager unavailable.");
  const controller = new AbortController();
  const { signal } = controller;
  const publish = async (task: BackgroundTask) => {
    if (signal.aborted) return;
    const id = `task:${task.id}`;
    if (wasDelivered(task.id) || getEvent(id)) return;
    const run = getRun(task.runId);
    if (!run) return;
    if (run.status === "cancelled") {
      if (["pending", "running", "suspended"].includes(task.status)) await manager.cancel(task.id);
      save({
        kind: "event",
        id,
        source: {
          kind: "source",
          provider: "background",
          id: task.id,
          channelId: run.channelId,
          runId: run.id,
          sentAt: new Date().toISOString(),
          receivedAt: new Date().toISOString(),
          direction: "incoming",
          timeBasis: "observed",
        },
        status: "ignored",
        catchup: false,
        relatedSources: [],
        messageIds: [],
      });
      return;
    }
    if (!["completed", "failed", "timed_out"].includes(task.status)) return;
    const result =
      task.status === "completed"
        ? z.object({ text: z.string() }).safeParse(task.result)
        : undefined;
    const text = result?.success
      ? result.data.text
      : task.error?.message || "Background task failed.";
    save({
      kind: "event",
      id,
      source: {
        kind: "source",
        provider: "background",
        id: task.id,
        channelId: run.channelId,
        runId: run.id,
        sentAt: task.completedAt?.toISOString() || new Date().toISOString(),
        receivedAt: new Date().toISOString(),
        direction: "incoming",
        timeBasis: task.completedAt ? "source" : "observed",
        url: run.source?.url,
      },
      status: "ready",
      summary: task.status === "completed" ? text : `Background research ${task.status}: ${text}`,
      catchup: false,
      relatedSources: run.source ? [run.source] : [],
      messageIds: [],
    });
  };
  const live = manager.stream({ resourceId, abortSignal: signal }).pipeTo(
    new WritableStream({
      write: async (event) => {
        const { type, payload } = backgroundEventSchema.parse(event);
        if (type === "background-task-output") return;
        const task = await manager.getTask(payload.taskId);
        if (task) await publish(task);
      },
    }),
  );
  void live.catch(() => {
    if (signal.aborted) return;
    controller.abort();
    container.logger.error("Background event stream failed; inspect /tasks list.");
  });
  void (async () => {
    for (let page = 0; ; page++) {
      const { tasks, total } = await manager.listTasks({
        resourceId,
        status: ["pending", "running", "suspended", "completed", "failed", "timed_out"],
        page,
        perPage: 100,
      });
      for (const task of tasks) await publish(task);
      if ((page + 1) * 100 >= total) break;
    }
  })().catch(() => {
    if (!signal.aborted)
      container.logger.error("Background recovery delivery failed; inspect /tasks list.");
  });
  return () => controller.abort();
}
