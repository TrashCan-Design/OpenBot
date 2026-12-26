# Bounded built-in tool results

Run the permanent checks from a clean checkout:

```sh
pnpm exec vitest run server/tool-results.test.ts server/drivers/agents-result.test.ts server/drivers/agents-proxy.test.ts server/agent-tool-policy.test.ts server/tool-results.e2e.test.ts
```

The end-to-end test launches the shared `launchVerificationServer` fixture with
its fake engine, temporary home and explicit loopback URL. It uses
`control-omb doctor`, `new-bot`, thread-pinned `send`, `messages`, and
`interrupt`. Profile/task setup uses that same isolated server's HTTP API.
It creates 70 idle profiles to produce a genuinely large roster, then calls
the real provider-mounted agents MCP process. No live models, computers,
credentials, user data or external services are used.

The assertions cover:

- `list_bots` returns a bounded preview and a real saved-result id.
- `tool_result_read` pages the missing text without repeating the original
  operation; every fixture profile remains present across the pages.
- The saved result belongs to both the bot and conversation. Another bot or
  sibling thread cannot read it, even with a valid capability of its own.
- Spoofed conversation ids, unauthenticated requests, oversized writes and
  invalid offsets are refused. Stop revokes the old capability; a fresh turn
  on the same conversation can still read its unexpired result.
- Unit/transport checks cover Unicode boundaries, redaction, expiry, cache
  pressure, missing handles and storage failure. Oversized errors remain
  errors; success is not turned into failure when caching is unavailable.

The test prints a persistent `*.tool-results.json` evidence path next to the
server log, containing the control commands, preview and read outcome. Raw
provider launch dumps and their temporary credentials are never retained.
Cleanup stops the exact fixture children and removes their temporary data.

## Bounds and limitations

Built-in agents-tool text replies above 24,000 UTF-16
code units receive a prefix of at most 16,000 plus a short notice. Pages use
those same character offsets without splitting surrogate pairs. Cache I/O has
a three-second timeout; the original tool call is not retried or cancelled
by that timeout. Tool errors keep their error status.

Saved text uses the existing secret-redaction rules and is capped at 128 Ki
UTF-16 code units; omitted tails are explicitly marked, never described as
fully saved. Redaction is best-effort, not a guarantee that arbitrary sensitive
prose can be recognized. Results expire after one hour without read-based
renewal, on app restart, or earlier under cache pressure. They are ephemeral,
not another persistent history/backup store. The cache holds at most 128
entries and 16 MiB of UTF-8 text total, with at most 16 entries and 2 MiB per
bot/conversation; expired entries are swept on access. JavaScript string memory
and bookkeeping can exceed the UTF-8 accounting size, but remain bounded.

## Reading browser observations

For an eligible successful text observation between 2,048 and 131,072
UTF-16 code units, OpenBot can return the first 3,000 characters, an
unchanged indication, or a short set of changed lines. Only consecutive
text observations of the same tool with matching arguments qualify for
comparison. The notice includes a saved result ID. An exact case-sensitive
`find` on `tool_result_read`
returns up to 1,200 characters around a match from the given offset.
Use `find_many` with two to six exact, case-sensitive terms instead of `find`
to check several values in one retained result. The first offsets follow
the requested order, with `null` for missing terms. Overlapping excerpts
merge in document order. Each match covers up to 600 characters. A normal
offset read still pages through the text. Searches never execute the
original action.

At 70% measured context usage, initial previews fall from 3,000 characters
to 1,800 for a page or 2,400 for a window. At 85%, the limits are 1,000 and
1,800 respectively. At that level an identical earlier observation can
return a reference after the current read succeeds and the retained text
is checked. The bot can expand the result while it remains available.
Previews expand again as reported usage drops.

The built-in browser normally limits each text part to 16,000 characters.
Explicit reads, targeted text extraction and errors retain a 32,000-character
allowance. Narrow a snapshot by selector or depth to see material beyond that
limit. A saved observation can only expand the text the tool actually returned.
An automatic snapshot after navigation can be shortened independently of the
navigation result. In Chat Completions, at 85% context occupancy, a repeated
successful observation can refer to an earlier identical tool result in that
request history, even across intervening calls.

The observation cache additionally checks the active turn generation.
Only use this path when the retrieval tool is available. Errors, mixed
image and text responses and snapshots beyond the retention bound stay
out of this cache. Native integrations that send results directly to the
provider can bypass this path. See [browser observations](browser-observations.md)
for coverage and the isolated tests.
