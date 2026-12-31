# Execution trajectories

An owner can turn on **Record execution trajectories** under **Settings → General**.
It starts with the next turn. Turning it off discards unfinished turn buffers.
Completed episodes and saved frames stay available through **Download**.
The usage readout counts JSONL and unique image bytes on the machine running
OpenBot. It refreshes while the settings panel is open and recording is on.
There is no automatic retention period or disk quota.

Recordings contain prompts, assistant text, reasoning supplied by the engine,
tool inputs and results, approvals, and screenshots. Credential fields, known
secrets and sensitive typing are masked. Screenshots retain their original
pixels. Treat recordings and exports as private and check them before sharing.

## Run the checks

From the repository root, run the following command.

```sh
pnpm exec vitest run server/trajectories server/routes/trajectories.test.ts src/components/TrajectoryLoggingRow.test.ts
```

The conversation test launches its own verification server and fake engine.
It sends three prompts, enables recording for the middle one, and checks the
stored reply and the download after recording stops. Other tests exercise
the journal bridge, reasoning deltas, tool output, browser escalation, concurrent
turns, permissions, storage accounting, owner checks and archive extraction.

## Read an export

The gzip-compressed tar contains a manifest and one or more
`trajectories/YYYY-MM-DD/<threadId>.jsonl` files. Each line is an
`openbot.trajectory.v1` turn. Dates use the turn's start time in UTC.
Read files one line at a time. Steps are ordered by their zero-based index.
A step's thinking precedes its action. Any reasoning after the last action is
in `final_thinking`.

For a non-null `observation_after.frame_sha256`, take the first two hash digits
as the directory name under `frames/`. The filename is the full hash followed
by `.webp`, `.png`, or `.jpg` according to `frame_mime`. Repeated observations
can refer to the same file. The manifest and archive reflect the same point in time.
Recording can continue during a download. Later appends and new frames appear
in the next download.
