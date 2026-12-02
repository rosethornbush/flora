import { PIIDetector } from "@mastra/core/processors";

import { createModel } from "../model";

export const pii = new PIIDetector({
  model: createModel("pii"),
  strategy: "redact",
  redactionMethod: "placeholder",
  errorStrategy: "strict",
  detectionTypes: [
    "name",
    "email",
    "phone",
    "address",
    "date-of-birth",
    "ssn",
    "credit-card",
    "api-key",
  ],
});
