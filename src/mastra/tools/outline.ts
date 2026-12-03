import { MCPClient } from "@mastra/mcp";
import { z } from "zod";

import { needsApproval } from "../agents/judge";

const headers = new Headers({
  Authorization: `Bearer ${process.env.OUTLINE_API_KEY}`,
});
if (process.env.OUTLINE_CF_ACCESS_CLIENT_ID)
  headers.set("CF-Access-Client-Id", process.env.OUTLINE_CF_ACCESS_CLIENT_ID);
if (process.env.OUTLINE_CF_ACCESS_CLIENT_SECRET)
  headers.set("CF-Access-Client-Secret", process.env.OUTLINE_CF_ACCESS_CLIENT_SECRET);

export const outline = process.env.OUTLINE_API_KEY
  ? new MCPClient({
      id: "flora-outline",
      servers: {
        outline: {
          url: new URL(
            z
              .url({ error: "Set OUTLINE_MCP_URL to your Outline MCP endpoint." })
              .parse(process.env.OUTLINE_MCP_URL),
          ),
          requestInit: { headers },
          requireToolApproval: ({ annotations }) =>
            annotations?.readOnlyHint !== true || annotations.destructiveHint === true,
        },
      },
    })
  : undefined;

export const outlineTools = (await outline?.listTools()) || {};
for (const [name, tool] of Object.entries(outlineTools)) {
  if (
    (tool.mcp?.annotations?.readOnlyHint !== true ||
      tool.mcp.annotations.destructiveHint === true) &&
    !/^outline_(create|update|archive|restore|delete|move|duplicate)_document$/.test(name)
  ) {
    delete outlineTools[name];
    continue;
  }
  if (name === "outline_list_documents")
    tool.description +=
      " Find the requested document when no confirmed reference exists. Inputs: query?, collectionId?, includeArchived?, offset?, limit?. Ask the owner to choose ambiguous matches.";
  if (name === "outline_fetch")
    tool.description +=
      ' Read the latest document with {resource:"document",id:<confirmed ID or URL>}. Reuse a confirmed reference; fetch fresh content before an edit.';
  if (name === "outline_update_document")
    tool.description +=
      ' Small document edits must be surgical: {id,editMode:"patch",findText:<unique exact fresh Markdown>,text:<requested replacement>}. Always supply editMode: the server defaults to replace. Preserve unrelated formatting/content. Never retry an uncertain write.';
  if (!tool.requireApproval) continue;
  const requireApproval = tool.requireApproval;
  tool.requireApproval = async (input, context) => {
    if (requireApproval !== true && !(await requireApproval(input, context))) return false;
    const trusted = z
      .object({ request: z.string(), runId: z.uuid() })
      .safeParse(context?.requestContext);
    if (!trusted.success) return true;
    return needsApproval(name, JSON.stringify(input), trusted.data.request, trusted.data.runId);
  };
}
