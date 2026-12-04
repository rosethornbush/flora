# flora

Personal Discord assistant. Sapphire handles Discord; Mastra runs agents, memory and background research. Codex OAuth uses your subscription with `gpt-6-luna`, including image input.

Only `DISCORD_OWNER_ID` can use Flora. Messages use Discord Components V2. Optional public browsing runs in isolated Docker services; Mac access uses a private read-only companion. Neither exposes a general shell or filesystem.

## Use

- DM Flora for one ongoing conversation across topics and restarts. New messages steer active work at the next model boundary. An in-flight action may already have finished. Attach up to four PNG, JPEG, WebP, GIF, PDF, plain-text or Markdown files, up to 10 MB each. Text documents are limited to 100,000 characters; unsupported formats are rejected.
- Forward a Discord message and add your instructions. Flora uses forwarded text, embeds and attachment links as context; supported images and audio use the same attachment handling.
- Reply to a message in Flora's DM to include its context and up to three reply ancestors. Deeper history is available through private DM lookup. Source IDs, sent/edit/receipt times and reply relationships are retained. Referenced attachments share the four-file limit. Replies to pending questions answer that question; other messages continue or redirect the work.
- Send voice messages or audio attachments; Flora transcribes them through your Codex subscription, then responds in text. Spoken answers work for pending questions too. Each message allows up to four attachments, up to 10 MB each; audio is limited to 10 minutes and 30 MB decoded per file. Longer audio is rejected, not truncated.
- `/ai prompt:...` returns a standalone public answer. A private selector supplies relevant non-sensitive preferences; a privacy check approves that context before public web/weather tools receive it. PII redaction and a final privacy check gate publication. The public agent has no private account tools or raw history and does not update private memory. Failed checks publish only a generic error. This runs independently of DM steering.
- Flora types before tools run, shows tool names with argument previews and truthful statuses, then gives the final answer. It can send useful progress or partial results while continuing work. Questions retain buttons, selects and a **Write answer** modal; text and voice answers also work.
- Send exactly `stop` to cancel current work, its background tasks and queued follow-ups. Independent background tasks and schedules continue.
- `/status` shows live Codex allowance remaining and reset times alongside active work. Usage covers the whole linked account, including Codex outside Flora. `/tasks list`, `/tasks show id:...` and `/tasks cancel id:...` manage background research.
- `/jobs list`, `/jobs show id:...` and `/jobs cancel id:...` manage reminders and recurring jobs. Cancelling a schedule, through chat or a command, also stops its active occurrence.
- `/help` shows conversation controls, account connections and work commands without needing the model.
- `/google connect` links Google or reconnects an account with `account:email`. With hosted callbacks, authorize in your browser and return to Discord; paused work resumes automatically. Without hosted callbacks, copy the full failed localhost address into `/google complete redirect:...`.
- `/codex connect` shows a sign-in button and device code. It works when Codex is disconnected and refreshes the model credentials and ChatGPT app tools without a restart.
- `/todoist connect` links Todoist through the hosted callback and reloads its tools. Pending Codex and Todoist logins expire after 15 minutes and need a new command after a bot restart.

Ask naturally for weather, web searches, URL reading, background research, reminders, recurring tasks or past conversations. Codex handles web searches, opening pages and finding text server-side through your subscription. Citation annotations become clickable links in Discord. Weather uses wttr.in with wttr.is as a fallback, without an API key. Answer questions with choices, the Write answer modal, or a DM reply. Parallel tool calls keep their questions and approvals separate. Schedule changes pass through a separate tool-free judge. When the judge declines or fails, Flora asks for approval before executing.

Ask for grocery preparation, meals, appointment/concert details, flight comparisons, purchase research, briefings, departure checks, condition watches or follow-through. These combine existing tools with current context. Recurring work needs an approved real schedule. Watches stay silent until a condition newly matches or meaningfully changes; unavailable sources become visible failures. Preparation and watches are read-only. Email/text drafts stay in your DM; Flora does not send messages to other people, purchase, book, invite attendees or notify them. Calendar writes are limited to owned events without attendees.

Flora discovers Outline, Todoist, Google, directions, configured browser and enabled ChatGPT app tools, loading up to three matches per search. Mention an app such as `@Target` to use it. Apps use the ChatGPT account linked through `/codex connect` or `pnpm run codex:login`. Search Service, Shop, Target and GitHub are enabled by default; add other integration slugs to `CHATGPT_APPS`, then restart. Connected app tools must be explicitly read-only. Outline document changes retain approval checks; communication/sharing tools are excluded. Connected apps are unavailable to public `/ai`.

App widgets are not rendered in Discord. Target search results expose selected catalog fields to Flora: product IDs, names, descriptions, brands, links, prices and shipping availability. Other widget metadata stays hidden. Other apps may still return widget-only results; an empty tool response does not mean there were no matches.

Discovered tools stay available while their discovery results remain in conversation history, including after a restart. Questions, search, weather, reminders and profile tools remain directly available.

## Setup

Add your Discord bot credentials to `.env`:

```dotenv
DISCORD_TOKEN=your_bot_token
DISCORD_OWNER_ID=your_user_id
CODEX_MODEL=gpt-6-luna
FLORA_TIMEZONE=America/Los_Angeles
```

Invite the bot with `bot` and `applications.commands` scopes. No privileged Message Content intent is needed for DMs. Sapphire registers commands through each command's `registerApplicationCommands` method on startup.

Connect Flora to your Codex subscription with device auth:

```sh
pnpm run codex:login
```

Open the printed URL and enter the device code. Flora saves credentials to `~/.config/flora/oauth.json` (or `CODEX_AUTH_FILE`) with permissions `0600`. Login and token refresh work on Linux and macOS; no Keychain is used.

Start with `pnpm run bot:start`; use `pnpm run bot:dev` for watch mode. Mastra Studio runs separately with `pnpm run dev`.

Voice transcription requires `ffmpeg` and `ffprobe` on PATH (`brew install ffmpeg` installs both on macOS). The Docker image includes both. No separate audio API key is needed. Audio files are temporary and removed after transcription; transcripts become part of conversation history.

Hosted Codex search needs no separate web search API key.

Set `HERE_API_KEY` for driving, public transit, walking and biking directions. No HERE app ID is needed. Flora uses existing profile preferences when you omit a travel mode and asks for an origin when needed. Transit supports departure or arrival times; driving estimates exclude live traffic. Each call makes at most two place lookups and one routing request, without retries. HERE usage is not tracked locally or capped against your monthly free allowance.

Outline connects through MCP when `OUTLINE_API_KEY` is set. Set `OUTLINE_MCP_URL` to your own Outline MCP endpoint; there is no default server. A missing or invalid URL fails configuration before any request sends the key. Flora discovers the available document tools at startup. Read-only tools run directly. The approval judge allows clearly requested edits; uncertain or unrequested changes ask for Discord approval.

For Cloudflare Access, set `OUTLINE_CF_ACCESS_CLIENT_ID` and `OUTLINE_CF_ACCESS_CLIENT_SECRET` to a service token allowed by the application's Service Auth policy. Access verifies the service token without interactive login, and Outline verifies the bearer API key. Without `OUTLINE_API_KEY`, Outline tools are disabled.

With hosted callbacks, use `/todoist connect` in Flora's DM. The browser returns to Flora automatically, and tools reload without restarting. Todoist registers its OAuth client on first connection; no API key is needed. Credentials persist in SQLite.

For local-only use, `pnpm run todoist:login` retains the loopback browser flow. Run it on Flora's host, then restart Flora to reload tools. Before login, Todoist tools are disabled. Read-only tools run directly; writes use the same approval judge as Outline.

For personal Gmail and Google Calendar, enable the Gmail API and Google Calendar API in a Google Cloud project. In Google Auth Platform, configure the audience as External and add every Google account you want to link as a test user. Create a Web application OAuth client with this authorized redirect URI:

```text
http://127.0.0.1:5534/oauth/callback
```

Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`. Use `/google connect` in Flora's DM and authorize in your browser. With `FLORA_PUBLIC_URL` configured, Google returns to Flora and paused work resumes automatically. Without it, submit the full localhost redirect address with `/google complete redirect:...`. Missing or expired Google authorization pauses the tool and shows a login link. Ordinary conversation can continue while login is pending. Links expire after 15 minutes; use `/google connect` for a new one.

The terminal alternative remains `pnpm run google:login`. Without hosted callbacks, open its link on the bot's machine; with hosted callbacks, the running bot finishes login. Calendar scopes allow event reading/writing and calendar listing; Gmail uses only `gmail.readonly`. Calendar changes use the approval judge. Email tools search messages and read messages/threads without sending, modifying or marking mail read.

Connect once per account, choosing a different account at Google sign-in. Credentials are stored by email; logging into one account preserves the others. Discord login updates the running bot without a restart. A reconnect link for a specific account must authorize that same account. Gmail searches and calendar lists search all linked accounts by default and label results with the account email. Flora can list linked accounts or target one email. Message/event reads and calendar writes require a target account when several are linked. Page tokens belong to their originating account. Existing single-account credentials migrate on first Google tool use.

Google refresh tokens persist in SQLite; the SDK refreshes access tokens automatically. Keep both the database and Google client credentials when deploying in Docker. Google OAuth apps in Testing expire these refresh tokens after seven days; [Google's OAuth documentation](https://developers.google.com/identity/protocols/oauth2) explains publishing status and token expiration. [Google's setup guide](https://developers.google.com/workspace/gmail/api/quickstart/nodejs) covers enabling the API and configuring consent.

## VPS with Docker

The multi-stage `Dockerfile` runs Node 24 Alpine as a non-root user. Only production dependencies enter the final image; pnpm and development tools stay in the build stage. The tsx CLI starts the bot so Sapphire discovers TypeScript commands, listeners and interaction handlers. `ffmpeg` supports voice messages, and timezone data supports configured local times.

1. Copy `.env.example` to `.env` and set the Discord credentials and Google client credentials.
2. Create a [remotely managed Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/). Put its token in `CLOUDFLARE_TUNNEL_TOKEN`.
3. Choose a stable hostname and set `FLORA_PUBLIC_URL=https://flora.example.com`. In the tunnel dashboard, route that hostname to `http://flora:8080`. Flora serves OAuth callbacks, `/healthz` and the authenticated Gmail notification endpoint; Studio and agent APIs are not exposed. Compose publishes no host ports.
4. Add `https://flora.example.com/oauth/google/callback` as an authorized redirect URI on the Google Web application client. Keep the localhost URI too if you still use local login.
5. Configure [Tailscale](#tailscale-device) and the MQTT password file and credentials described under [Mac Messages and Find My](#mac-messages-and-find-my), then run `docker compose up -d --build`. In Discord, use `/codex connect`, `/google connect`, and `/todoist connect`. The login commands do not call the model.

Compose keeps SQLite, images and Codex credentials in the `flora-data` volume at `/data`. Back it up; `docker compose down -v` deletes it. A new volume starts with no previous conversation or accounts. To keep an existing installation, stop it and migrate its database, attachments and Codex credentials before switching hosts.

Google login sessions persist across restarts. Codex and Todoist login sessions do not; request a new link/code after restarting. Callback responses are not cached and do not load third-party resources. Avoid debug request logging at the tunnel or proxy because OAuth callback URLs contain short-lived authorization codes.

### Tailscale device

Compose runs the official Tailscale container as its own device named `flora`. The VPS host does not need Tailscale. State persists in `tailscale-data`, preserving the device identity across restarts. Userspace networking needs no host network, TUN device or privileged container. The browser remains on its isolated network.

In the Tailscale admin console:

1. Enable MagicDNS and HTTPS certificates.
2. Define `tag:flora` with an appropriate tag owner. Grant `tag:flora` access to the Mac companion's TCP 443 and the Mac access to `tag:flora` TCP 8883. Merge these into the existing policy; broader existing allow rules also apply.
3. Generate a non-ephemeral auth key tagged `tag:flora`, pre-approved if device approval is enabled. Set `FLORA_TAILSCALE_AUTHKEY` in the VPS `.env`. The saved identity is reused on restart; a fresh state volume needs a valid enrollment key.

After starting Compose, check enrollment and the private MQTT listener:

```sh
docker compose exec tailscale tailscale status
docker compose exec tailscale tailscale serve status
```

Use the device's actual full DNS name shown by Tailscale for MQTT, normally `flora.<tailnet>.ts.net`. Compose automatically forwards private TLS port 8883 to Mosquitto. No VPS-side `tailscale serve` command is needed; Funnel is disabled. The config directory is mounted read-only so native Serve configuration updates can be detected.

Flora's Node HTTP(S) clients use Tailscale's outbound HTTP proxy, which resolves private tailnet names for Mac reads and the event stream. Local/Docker service requests bypass it. Public HTTP(S) requests using those clients also pass through the proxy; this is not an exit-node setup. Non-HTTP connections retain their normal Docker networking. The proxy and health endpoint have no host port bindings.

### Gmail monitoring

In the Google Cloud project used by the OAuth client, create a Pub/Sub topic and grant `gmail-api-push@system.gserviceaccount.com` publishing access. Create an authenticated push subscription targeting `${FLORA_PUBLIC_URL}/events/gmail`. Set its OIDC audience to that exact URL and choose a push service account.

Set `FLORA_GMAIL_TOPIC`, `FLORA_GMAIL_SUBSCRIPTION` and `FLORA_PUBSUB_EMAIL` to the full resource names and that service-account email. Follow [Google's authenticated push setup](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions) for the required IAM permissions. Flora verifies the Google-signed token, audience, verified email and subscription before accepting a notice.

First synchronization establishes a new-arrival baseline. Subsequent notices use incremental Gmail history; watches renew daily, with reconciliation every five minutes for missed notifications. Existing linked Gmail read scopes suffice. Gmail's internal date is labeled as provider receipt time; sender-declared Date headers remain source evidence.

Gmail notification source links select the linked account through `authuser` and search for the original email's RFC `Message-ID`, including archived/trash mail. They do not assume that a Gmail API ID is a web permalink. Messages without a `Message-ID` header retain their API references but have no generated web source link. Existing delivered notifications keep their original links.

New emails/texts may alert at any hour when they deserve attention: meaningful changes, decisions or actions, including material terms/rights changes as informational notices. Expected application-received acknowledgments stay quiet unless they contain a real next step or consequential new detail. Unsolicited marketing/recruitment stays quiet without known owner interest or an explicit watch; changes to an already booked event can still alert. Routine offline backlog becomes one catchup; currently urgent items remain separate. References and useful summaries persist; temporary monitored message bodies are discarded after processing. Ask to inspect notifications or source status to see failures and last sync times.

Private verification-code alerts include the exact codes, preserving leading zeros, plus the service and expiration when supplied. Distinct codes retain their source times; known expired codes stay quiet. Receiving a code alone is not treated as evidence of unauthorized access.

Private email and Messages alerts retain useful pickup/access codes, reference numbers, locations, deadlines and clickable action links from the source, including tokenized links. These details are delivered to the owner rather than being replaced with a sensitivity warning or a link back to the inbox. Missing source values are not invented. Relaying a link does not open or activate it.

### Public browser

The main Compose file configures `FLORA_BROWSER_URL` and starts pinned Playwright MCP and Squid images. Browser state is ephemeral, with no bot data/credentials or host control port. Public HTTP(S) traffic passes through a proxy that rejects private, loopback, link-local and tailnet destinations. Flora receives navigation, snapshots, clicks, form interactions, waits, screenshots and close tools; browser actions run directly through Playwright MCP.

### Mac Messages and Find My

Install [imsg](https://github.com/openclaw/imsg/blob/main/docs/install.md) on the Mac with `brew install steipete/tap/imsg`. Sign in to Messages and grant the companion runtime Full Disk Access. SMS additionally needs iPhone Text Message Forwarding. In the Mac checkout, run `pnpm install --frozen-lockfile`, copy `.env.mac.example` to `.env.mac`, set a random token of at least 32 characters, and run `pnpm run mac:start`. Use `FLORA_IMSG_PATH` when the executable is not on the service's PATH. The Mac must remain awake and connected for live monitoring.

The companion binds to loopback and exposes authenticated status, chat/history reads and resumable events only. It never invokes send, mark-read or injection commands. Database replacement establishes a new baseline and records an unverifiable gap; reconnects reconcile recent edits in known chats.

Join the Mac to the same tailnet as Flora's Docker device. Expose the companion through a private, unused [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) HTTPS listener, restricted to `tag:flora` in tailnet grants. For the default port, run on the Mac:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8765
```

Set `FLORA_MAC_URL` to that private HTTPS address and use the same `FLORA_MAC_TOKEN` on Flora. Do not copy the main `.env` to the Mac. For login startup, fill the absolute Node/checkout paths in `deploy/flora-mac.plist` before installing it as a LaunchAgent. These source files do not install or enable the service themselves.

For Find My, use [FindMySyncPlus](https://github.com/manonstreet/FindMySyncPlus) and its documented key-extraction workflow. Devices/items require macOS 14.4 or later; friend locations require macOS 15 or later. Extraction temporarily changes SIP/AMFI; restore and verify protection afterward. Keep keys in the Mac app's Keychain and grant that app Full Disk Access. Import the required device and friend keys, assign/export all entries Flora should receive, and enable its MQTT scheduler and login startup. Newly visible entries also need export assignment; the feed is not proof of a complete Find My inventory.

The main Compose file includes Mosquitto. Before starting the stack, configure a Mosquitto password file outside the checkout with interactive `mosquitto_passwd` for `flora` and `flora-mac`; set its path in `FLORA_MQTT_PASSWORD_FILE`. On Linux, give it UID/GID `1883:1883` and mode `0600` so the non-root broker can read it. Set `FLORA_MQTT_USERNAME=flora` and `FLORA_MQTT_PASSWORD` to the subscriber's credentials. The broker image includes its config and ACL with private permissions and Mosquitto ownership, avoiding startup ownership changes to read-only mounts. The bundled ACL gives Flora read-only access and the Mac app publishing access. Keep the default `findmysyncplus/` prefix, or update both the ACL and `FLORA_FINDMY_PREFIX` together and rebuild the broker.

Configure FindMySyncPlus with Flora's Tailscale device hostname, port 8883, TLS and the `flora-mac` credentials. The container's Serve config forwards this to the broker; no host port or VPS Tailscale installation is used. No Home Assistant instance is needed. Flora uses `location_timestamp`, never the publisher's fallback `last_update`; it retains latest positions, not a movement archive. Select the primary phone in conversation. An origin is usable only with a source reporting online, a fix no older than five minutes, accuracy within 250 metres and no stale flag. Unknown or unusable fixes require an explicit origin.

### Start the updated stack

Deploy the updated checkout to the VPS after configuring the services above, including `FLORA_TAILSCALE_AUTHKEY` and `FLORA_MQTT_PASSWORD_FILE`. One Compose file starts Flora, its Tailscale device, Cloudflare Tunnel, browser/proxy and MQTT:

```sh
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 flora tailscale browser browser-egress mqtt
```

Keep the existing `flora-data` volume so account connections and memory survive. Reconnect through `/codex connect`, `/google connect` or `/todoist connect` only if that account reports disconnected. The bot removes obsolete `/new` and `/steer` registrations on startup. Google monitoring needs the Pub/Sub settings before startup; the Mac companion and FindMySyncPlus run separately on the Mac.

Check the actual Discord flow after startup:

- Start research, send a correction while it works, and confirm the final answer follows the correction. Ask for an interim update during longer work. Send `stop` to cancel.
- Reply to a previous DM and attach a small PDF or text document; confirm Flora can use the cited source and document.
- Ask for source status, recent Messages and exported devices. Select the primary phone and confirm its fix timestamp/accuracy before using it for departure advice.
- After Gmail/Messages report ready, have a new relevant incoming message arrive. Confirm one owner-DM alert and ask about it in a follow-up. Initial Gmail sync deliberately skips old mail.
- Ask for a public-page browser lookup, then an owner-approved reminder/watch with a real time or interval. Confirm delivery in the same DM.
- Use `/ai` in a shared channel with a harmless request and confirm the reply contains no private details. This spot check does not establish complete privacy coverage.

## Local data

Conversations, profile, working memory, source references, pending decisions, schedules and task/event state persist in SQLite. Working memory is a small directory of verified recurring app/project/document references. It excludes task/list contents, counts, research summaries, temporary conversation context and test scenarios. Lasting owner-stated preferences/facts remain in profile; test/hypothetical content is saved only when explicitly requested. A confirmed Outline reference survives restarts; its contents are fetched fresh before use or editing.

Working-memory edits use Mastra's native `vnext` search-and-replace tool: append one entry or replace/delete an exact existing entry, preserving unrelated entries. This API is experimental in the pinned Mastra version. A failed search can append rather than replace, so Flora must check the current entry and tool result before claiming a correction. Ask to inspect/correct/forget saved entries; changing the template does not automatically erase older saved content. Conversation continuity remains in history/observational memory rather than being copied into durable working memory. "No tools" includes memory updates.

Mastra observations/reflection compact the continuous conversation. Original source times, IDs and replies remain visible in compact headers; native admission timestamps preserve memory ordering when input arrives late. Button/modal answers retain separate interaction references. Edits/deletions invalidate older source context and stop affected active work, without replaying actions. Profile learning uses owner-authored text rather than quoted documents or forwarded messages.

Delivered alerts, reminders and research/preparation results join private conversation context when the thread is idle. Active follow-ups receive recent delivered context directly. Split messages retain individual IDs. Uncertain sends stop for review rather than blind replay; memory persistence failures do not resend already-delivered messages. Source status distinguishes configuration, last observed state and fresh usable data.

Default database: `file:./mastra.db`. Set `FLORA_DATABASE_URL=file:/absolute/path/mastra.db` so Studio and the bot share the same file. Images persist in `.flora/attachments`; override with `FLORA_ATTACHMENTS_DIR`.

Questions and approvals survive restarts. Deleted question cards do not prevent answering in chat or stopping work. Interrupted foreground work is marked interrupted instead of replaying writes. Background research uses Mastra's durable task manager. Unstarted overdue reminders send once after startup; unstarted recurring jobs catch up once and then schedule their next future occurrence. An interrupted occurrence with uncertain actions or delivery is marked failed for review, never replayed automatically.

Keep the database, attachments and OAuth credentials when moving hosts or deploying in Docker. Credentials default to `~/.config/flora/oauth.json`; override with `CODEX_AUTH_FILE`. Codex uses the official OpenAI Responses SDK. Token refresh is locked across processes. If authentication expires, reconnect with `/codex connect`; the terminal alternative is `pnpm run codex:login`.

### Prompt caching

Flora sends stable hashed Codex session IDs scoped by agent and conversation/context, with deterministic tool ordering. Core instructions stay stable; fresh owner clock/profile/source context is appended at the model-request boundary without entering stored history. Public answers use their supplied message timestamp. The final-answer step disables tool calls while retaining their definitions. Native memory compaction remains enabled.

Each completed model call logs `Model usage`: agent/model IDs, a call ID and hashed session ID, `inputTokens` (`total`, `noCache`, `cacheRead`, `cacheWrite`), `outputTokens`, and `durationMs`. Streaming calls also report `firstOutputMs`, measured to the first text, reasoning or tool-argument delta. Unreported counts remain unavailable rather than being counted as zero. These records contain no prompts, messages, page bodies or credentials.

Native observation/reflection events log `Memory cycle`, with phase and numeric usage/counts. Their session ID matches the main conversation's model records, allowing cache hits before and after memory activity to be compared. An observation-complete event reports generated observations, not necessarily immediate activation; these logs support correlation rather than proving the cause of every miss. Tool discovery and compaction can legitimately change the reusable prefix. Helper agents, PII processing, observer and reflector calls have separate cache identities and usage records.

After updating/rebuilding Flora, inspect `docker compose logs --since=10m flora`. Compare `inputTokens.cacheRead` against `inputTokens.total` over several calls in the same session, alongside latency and memory events. Prompt caching still generates a fresh answer on every call; there is no local answer replay cache, extra service, or new environment setting. Actual hit rates, latency gains and Codex allowance effects require live measurement.

## Checks

`pnpm run lint`, `pnpm run fmt:check`, `pnpm exec tsc --noEmit`, `pnpm run build`.
