import { createHash, randomUUID } from "node:crypto";

import { ConsoleLogger } from "@mastra/core/logger";
import { type JSONValue, wrapLanguageModel } from "ai";

import { createLanguageModel } from "../providers/codex";
import { resourceId } from "../state";

export const modelLogger = new ConsoleLogger({ name: "Flora models", level: "info" });

export function cacheSessionId(agentId: string, contextId: JSONValue) {
  return createHash("sha256")
    .update(JSON.stringify([agentId, contextId]))
    .digest("hex");
}

export function createModel(agentId: string) {
  const model = createLanguageModel(process.env.CODEX_MODEL || "gpt-6-luna");
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const contextId = params.providerOptions?.openai?.promptCacheKey ?? resourceId;
        const sessionId = cacheSessionId(agentId, contextId);
        return {
          ...params,
          tools: params.tools?.slice().sort((a, b) => a.name.localeCompare(b.name)),
          headers: { ...params.headers, "session-id": sessionId },
          providerOptions: {
            ...params.providerOptions,
            openai: { ...params.providerOptions?.openai, promptCacheKey: sessionId },
          },
        };
      },
      wrapGenerate: async ({ doGenerate, params }) => {
        const startedAt = performance.now();
        const result = await doGenerate();
        modelLogger.info("Model usage", {
          callId: randomUUID(),
          agentId,
          modelId: model.modelId,
          sessionId: params.headers?.["session-id"],
          durationMs: Math.round(performance.now() - startedAt),
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        });
        return result;
      },
      wrapStream: async ({ doStream, params }) => {
        const startedAt = performance.now();
        const callId = randomUUID();
        let firstOutputMs: number | undefined;
        const result = await doStream();
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(chunk, controller) {
                if (
                  firstOutputMs === undefined &&
                  ["text-delta", "reasoning-delta", "tool-input-delta"].includes(chunk.type)
                )
                  firstOutputMs = Math.round(performance.now() - startedAt);
                if (chunk.type === "finish")
                  modelLogger.info("Model usage", {
                    callId,
                    agentId,
                    modelId: model.modelId,
                    sessionId: params.headers?.["session-id"],
                    durationMs: Math.round(performance.now() - startedAt),
                    firstOutputMs,
                    inputTokens: chunk.usage.inputTokens,
                    outputTokens: chunk.usage.outputTokens,
                  });
                controller.enqueue(chunk);
              },
            }),
          ),
        };
      },
    },
  });
}
