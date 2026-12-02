import type { ProcessInputStepArgs } from "@mastra/core/processors";

export const turnBudget = {
  maxSteps: 15,
  prepareStep: ({ stepNumber, systemMessages }: ProcessInputStepArgs) => {
    if (stepNumber < turnBudget.maxSteps - 1) return;
    return {
      toolChoice: "none" as const,
      activeTools: [],
      systemMessages: [
        ...systemMessages,
        {
          role: "system" as const,
          content:
            "Tool budget reached. Give final answer from verified results. State gaps; no more tools.",
        },
      ],
    };
  },
};
