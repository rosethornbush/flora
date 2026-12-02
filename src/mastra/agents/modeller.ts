import { Agent } from "@mastra/core/agent";

import { model } from "../model";
import { profilePolicy } from "../prompts";

export const modeller = new Agent({
  id: "modeller",
  name: "User modeller",
  model,
  instructions: `${profilePolicy}\nExtract <=3 qualifying owner-stated facts. Assistant/quoted/forwarded content isn't owner evidence. One message cannot prove repetition. No unconfirmed patterns, questions or corrections; profile tool handles corrections. Default {"facts":[]}. JSON only: {"facts":[{"text":string,"certainty":"stated"}]}. No tools.`,
});
