import { Mastra } from "@mastra/core/mastra";
import { askUserTool } from "@mastra/core/tools";

import { agent } from "./agents/agent";
import { judge } from "./agents/judge";
import { modeller } from "./agents/modeller";
import { publicAgent } from "./agents/public";
import { publicContext, publicPrivacy } from "./agents/public-context";
import { researcher } from "./agents/researcher";
import { storage } from "./storage";
import { chatgptTools } from "./tools/chatgpt";
import { directions } from "./tools/directions";
import { messageOwner, readDiscord } from "./tools/discord";
import { googleTools } from "./tools/google";
import { outlineTools } from "./tools/outline";
import { manageJobs, profile } from "./tools/personal";
import { todoistTools } from "./tools/todoist";
import { weather } from "./tools/weather";
import { webSearch } from "./tools/web";

export const mastra = new Mastra({
  agents: { agent, judge, researcher, modeller, publicAgent, publicContext, publicPrivacy },
  tools: {
    directions,
    message_owner: messageOwner,
    read_discord: readDiscord,
    ask_user: askUserTool,
    web_search: webSearch,
    weather,
    manage_jobs: manageJobs,
    profile,
    ...chatgptTools,
    ...outlineTools,
    ...todoistTools,
    ...googleTools,
  },
  backgroundTasks: {
    enabled: true,
    globalConcurrency: 2,
    perAgentConcurrency: 2,
    backpressure: "queue",
  },
  storage,
});
