# Laptop model and Data permissions

## Scope

A laptop Data turn requires an enrolled Windows worker, the same bot and selected model on both sides, Computer set to Off, and `mcp:data:data_describe` in the bot’s allow list. The only additional selector supported in this mode is `mcp:data:data_rows`. The laptop needs a local Data file for that bot. In **File → Run tasks on this laptop**, approve the model and then **Allow Data tool** for that bot. Each choice starts with the tool disabled. A Data preview, a shared desktop permission and a model text grant each leave this tool disabled on their own.

The model can list up to 32 tables or request the first 20 rows and 32 columns of a named table. The describe tool takes an optional exact table name. Adding `mcp:data:data_rows` on both sides changes the target identity and requires a new laptop grant. It exposes a separate tool taking `target` and a zero-based `offset` from 0 through 1,000,000. Each call reads at most 20 rows. The worker uses the existing local preview reader. Main checks the bot’s current scope and approval mode for each request. The laptop checks the file identity again before releasing a result. Replacing the file requires a new grant. A model can see the returned values, so choose only a bot whose data may go to that provider. Secret filtering is best effort.

Eligible OpenAI-compatible tool runtimes use this Data transport. The job carries no connection descriptor, SQL, shell command, local path or model credential. Other tool selections retain the existing placement rules. An older worker that has no Data grants advertises none.

An eligible official Codex model can receive up to four conversation images totaling 4 MiB after a separate **Allow images** choice. The worker validates the image bytes and stages each attachment inside the private, temporary folder for one isolated call. The worker removes the folder on exit. Eligible isolated Claude turns also accept the requested effort level. Neither provider opens a persistent CLI session for these requests.

## Optional DeepSeek and Kimi Code APIs on Windows

Use the same instance ID, driver and built-in model on Main and Windows. Set the relevant switch to `1` in both instance environments. Set the API key only on Windows. Approve the specific model in **File → Run tasks on this laptop**. These modes handle isolated text and conversation history. They do not launch a CLI, use its login or grant tools.

| Provider | Switch | Windows credential | Fixed endpoint |
| --- | --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/) | `OPENBOT_DEEPSEEK_WORKER_API` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com/chat/completions` |
| [Kimi Code](https://www.kimi.com/en/help/kimi-code/models) | `OPENBOT_KIMI_WORKER_API` | `KIMI_CODE_API_KEY` | `https://api.kimi.ai/coding/v1/chat/completions` |

## Optional Gemini API on Windows

The Gemini driver can serve laptop text and approved JPEG, PNG and WebP requests through Google's [generateContent API](https://ai.google.dev/api/generate-content). These calls may incur API charges. The regular CLI account does not authorize them.

1. Choose the same Gemini instance ID and built-in model on Main and the enrolled laptop. Set `OPENBOT_GEMINI_WORKER_API` to the string `1` in both provider instance environments.
2. Configure `GEMINI_API_KEY` in the Windows provider environment only. Keep it out of chat, Main and worker enrollment files. This mode excludes custom endpoints, Vertex mode and a competing `GOOGLE_API_KEY`.
3. Approve that instance and model under **File → Run tasks on this laptop**. Grant images separately if needed. Use a text-only bot with Computer off and no tools. The worker sends one request directly to Google. It refuses redirects, tool calls, incomplete replies and unapproved models. It omits private reasoning from the reply.

The Gemini tests below use synthetic responses. A real key and an available model are still needed for qualification.

## Text documents in a direct request

In a paired owner session, choose a text-only bot with Computer off and no tools. Attach up to four distinct UTF-8 text, Markdown, CSV, TSV, JSON, DOCX, PPTX, XLSX, ODT, ODP or ODS files. An Office archive can be up to 4 MiB with up to 2 MiB of selected XML. Combined extracted text is limited to 64 KiB. This extracts paragraph text and cached cell values. It skips formatting, embedded images and macros and never evaluates formulas. Documents with unsupported compression, encryption or unsafe parts are rejected. Start the question with `@laptop+files `. The laptop receives extracted text, display names and file digests. Main checks the session, attachment boundaries and contents again at worker claim. A changed file cannot replace the one reviewed. The selected provider can read the documents. Keep credentials out of them.

## Repeatable checks

Run these from the repository root.

```sh
node --test electron/execution-worker.node-test.mjs electron/execution-settings.node-test.mjs
pnpm exec vitest run --maxWorkers=1 server/execution/worker.test.ts server/execution/laptop.e2e.test.ts server/execution/laptop-documents.test.ts server/execution/worker-data.test.ts server/execution/worker-wake.test.ts server/execution/provider.test.ts server/execution/preparation.test.ts server/drivers/gemini-worker.test.ts server/drivers/codex-background-text.test.ts server/drivers/openai-chat.test.ts server/drivers/chat-mcp-tools.test.ts
pnpm exec vitest run --maxWorkers=1 server/drivers/claude.test.ts -t 'isolated laptop|approved laptop'
pnpm exec tsc -p tsconfig.server.json --pretty false
```

The Linux own-home fixture uses a paired owner, a disposable key, a simulated online peer and signed HTTP calls. Check that a desktop grant cannot claim the Data turn and that SQL, saved result IDs and desktop actions are refused. The worker integration tests exercise the Electron poller with a fake provider endpoint and a local Data fixture. Check approval before a read, rejection after file replacement or revocation, and the absence of secret values from the provider request.

## Isolated chat smoke check on 30 December 2026

Run `node --experimental-strip-types scripts/control-omb.ts launch` in the foreground. In a second terminal set `url` to the URL printed by that launch. The recorded run used `http://127.0.0.1:20525`.

```sh
dir=$(mktemp -d /tmp/openbot-laptop-fixture-XXXXX)
pnpm --silent control:omb doctor --url "$url" > "$dir/doctor.json"
pnpm --silent control:omb new-bot --name LaptopFixture --url "$url" > "$dir/bot.json"
bot=$(node -p "require('$dir/bot.json').bot.id")
pnpm --silent control:omb send --bot "$bot" --text "hello" --url "$url" > "$dir/send.json"
pnpm --silent control:omb wait --bot "$bot" --timeout 45 --url "$url" > "$dir/wait.json"
pnpm --silent control:omb messages --bot "$bot" --limit 10 --url "$url" > "$dir/messages.json"
```

The fixture returned `settled` and `idle`. The transcript contains the user’s `hello` and the response `hello from fake claude`. The JSON remained under `/tmp/openbot-laptop-fixture-0s9Cm` and the log under `/tmp/openmausbot-verification-evidence/server-1798617648875-292611.log` on the verification host. Ctrl-C stopped the fixture and removed its data directory.

These checks use simulated providers and worker connections. Windows sleep, lock, power transitions, local credential stores, live provider behavior and loss of connectivity on a physical tailnet still require hardware verification.
