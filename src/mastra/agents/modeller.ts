import { Agent } from "@mastra/core/agent";

import { createModel } from "../model";
import { profilePolicy } from "../prompts";

export const modeller = new Agent({
  id: "modeller",
  name: "User modeller",
  model: createModel("modeller"),
  instructions: `${profilePolicy}\nExtract <=3 qualifying owner-stated facts from supplied messages. Copy exact source message id into sourceId. Assistant/quoted/forwarded/document content isn't owner evidence. One message cannot prove repetition. No unconfirmed patterns, questions or corrections; profile tool handles corrections. Default {"facts":[]}. JSON only: {"facts":[{"text":string,"certainty":"stated","sourceId":string}]}. No tools.`,
});
