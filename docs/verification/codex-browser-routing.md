# Codex browser routing

Codex bot processes use OpenBot's selected browser and desktop tools. OpenBot
disables Codex Apps, Plugins and inherited personal MCP servers for the bot
process. Register a personal MCP server in OpenBot to make it available to
the bot. The standalone Codex configuration and native web search setting
stay unchanged.

Agents, Browser and Computer list tools directly. Data, Device, Phone,
HighLevel and custom catalogs can use a directory when large. It exposes `search_tools`, `describe_tool` and
`call_tool`. Verify that an approved tool remains callable by its exact name
and that the directory excludes tools outside the bot's selection.

## Distinguish search events

- Native web search and `openPage` concern web content. The live search
  acceptance below checks this path.
- Native `tool_search` discovers tools. Verify a single span for a matching
  native item or a matching session record for that thread and turn.
  Exercise fresh and resumed sessions, late file creation, duplicate events
  and missing evidence. Keep queries and outputs out of the span.
- The OpenBot directory exposes explicit MCP operations. After a list-change
  notification, the previous complete directory stays available until a
  successful refresh. Check that tool selection and approval still apply.
- A change in context or the [number of metered inputs](usage-ledger.md)
  alone cannot prove a search.

## Regression checks

```sh
pnpm exec vitest run server/drivers/codex-search-events.test.ts server/drivers/codex-turn-usage.test.ts
pnpm exec vitest run server/browser-runtime.test.ts server/harness-mcp-proxy.test.ts server/surface.test.ts server/drivers/codex.test.ts scripts/testing/native-search-evidence.test.ts
pnpm exec vitest run server/drivers/codex-tool-search.test.ts server/drivers/codex-mcp-names.test.ts server/mcp-gate.test.ts server/mcp-remote-proxy.test.ts
pnpm exec tsc --noEmit -p tsconfig.server.json
```

Check navigation errors stay errors, failed navigation is not replayed, and successful navigation returns a compact snapshot from the same authorized session. A snapshot failure must be reported as such, without claiming navigation failed. Human takeover and scope checks still apply.

## Optional real-model acceptance

These checks spend real model quota. Each script launches a temporary server and bot; never point it at a live workspace. Provide absolute paths through these environment variables:

- `OMB_VERIFY_CODEX_CLI`: installed Codex executable.
- `OMB_VERIFY_CODEX_AUTH`: existing Codex sign-in file. Copied into the temporary fixture only, removed on cleanup, never included in the report.
- `OMB_VERIFY_OUTPUT`: local evidence directory; do not commit raw transcripts or screenshots containing private data.
- `OMB_VERIFY_MODELS`: optional comma-separated models (default `gpt-5.6-luna`).

For browser acceptance, also set `OMB_VERIFY_BROWSER_BINARY` to the installed pinned agent-browser executable and `OMB_VERIFY_BROWSER_CHROME` to Chrome. Run:

```sh
node --experimental-strip-types scripts/verify-codex-browser-acceptance.ts
node --experimental-strip-types scripts/verify-codex-search-acceptance.ts
```

The browser check gives goal-only prompts to open Google Calendar and read the public project page. It independently observes the active browser URL and saves screenshots. Calendar's public landing page or sign-in page proves navigation only, not authenticated calendar access. It approves only the fixture's navigation/observation tools; shell, login and unrelated requests remain blocked. The search check requires successful native search and openPage records, and the answer must cite the same official URL returned by that page fetch. Missing actions, other actions, failed fetches, and unrelated citations do not pass. Report-writing failures still run fixture cleanup.

Inspect `acceptance.json` including failures and final responses. Website redirects, network errors and model variability remain possible; do not replace a failed run's evidence with a later success.
