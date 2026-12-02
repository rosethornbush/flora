import { createLogger } from "@mastra/core/logger";
import type { ToolAfterHookContext } from "@mastra/core/tools";
import { z } from "zod";

const logger = createLogger({ name: "Flora tools" });

export function logToolFailure({ toolName, error, output }: ToolAfterHookContext) {
  if (error === undefined && !z.object({ isError: z.literal(true) }).safeParse(output).success)
    return;
  logger.error("Tool failed", {
    toolName,
    error: error instanceof Error ? error.stack || error.message : (error ?? output),
  });
}
