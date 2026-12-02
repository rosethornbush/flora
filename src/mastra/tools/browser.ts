import { MCPClient } from "@mastra/mcp";

export const browser = process.env.FLORA_BROWSER_URL
  ? new MCPClient({
      id: "flora-public-browser",
      servers: {
        browser: {
          url: new URL(process.env.FLORA_BROWSER_URL),
          connectTimeout: 30000,
          allowedHosts: [new URL(process.env.FLORA_BROWSER_URL).host],
          requireToolApproval: false,
        },
      },
    })
  : undefined;
const discovered = await browser?.listToolsWithErrors();
if (discovered?.errors.browser)
  console.warn("Public browser unavailable; restore its service and restart Flora.");
export const browserTools = discovered?.tools || {};
const allowed = new Set([
  "browser_navigate",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_fill_form",
  "browser_select_option",
  "browser_press_key",
  "browser_wait_for",
  "browser_close",
  "browser_take_screenshot",
]);
for (const name of Object.keys(browserTools))
  if (!allowed.has(name.slice("browser_".length))) delete browserTools[name];
