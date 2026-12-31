# A server of the person's own as their bots' home

What it covers: **Make <server> my home** on a server's circle, the one-time move
of this computer's bots to that server, and this computer then working for it by
itself; and that none of it happens for a server other people sign in to.

```sh
pnpm exec vitest run server/own-home.e2e.test.ts server/own-home.test.ts server/move-freeze.test.ts
node --test electron/own-home-main.node-test.mjs electron/lending-target.node-test.mjs electron/lend-automatically.node-test.mjs electron/one-home-main.node-test.mjs electron/cloud-rail.node-test.mjs electron/home-window.node-test.mjs electron/cloud-connections.node-test.mjs
```

`scripts/testing/own-home-fixture.ts` starts this computer's server as the
desktop app starts it, and servers of the person's own (`openbot serve`,
nothing of MausBot Cloud), each paired as a pairing link pairs it, with main's
own wiring for the move (`electron/own-home-main.mjs`) between them. Its
requests carry the pairing's session as the window's would. Temp homes and a
synthetic Claude CLI; no network.

`server/own-home.e2e.test.ts` checks:

- a server paired only with the person (no members, no other admin) says the
  session is its owner's (`own` on `/api/auth/session`) and that it takes a
  move; one with a member on its sign-in list says neither, is never offered,
  refuses **Make … my home** in plain words, and its move routes refuse that
  session;
- the move to the person's own server, with the app killed the moment the
  freeze and the switch would be written down: bots, a chat, a memory note and
  routines arrive under the same ids, the server switches on only what was on
  here, the webhook's bot says once (naming the server) that its address
  changed, this computer is frozen for good and refuses a turn with "This bot
  lives on <server> now.", its project folder is lent with the server, its
  phone link stops and the window opens the server;
- no occurrence of any routine runs on both sides, and the one due right after
  the move runs on the server only;
- this computer's real lending (`createComputerSharing` over
  `createLendingTarget` with the move's `home()`) lends itself to the person's
  own server with no click and never the terminal, lends nothing to the server
  it shares with others, and Pause stops it.

The node tests add the rest: a choice is bound to the server's identity, the
offer needs the server's fresh word that it is the person's alone and no move
under way, Make … my home is refused on My Cloud, a team's Cloud, a server not
signed in or too old; every pass goes over the window's sign-in to that server
only and never signs it out; lending to that server stops once it has other
people on it or another server answers at its address; while a server of the
person's own is chosen no move to My Cloud starts; the frozen screen names the
server and never asks for a MausBot Cloud sign-in; and connected apps through
MausBot's service stay on this computer (a final, plain reason) when the server
has no such service, so the move's check still passes.

## Moving to an always-on personal server

```sh
pnpm exec vitest run electron/own-home-always-on.e2e.test.mjs server/own-home.e2e.test.ts server/own-home.test.ts server/move-freeze.test.ts --maxWorkers=1
node --test electron/{cloud-send*,one-home*,own-home*,cloud-lending}.node-test.mjs
```

The Linux fixture pairs a disposable Main with an isolated desktop. It uses a
synthetic Tailscale status and controls the result of the laptop readiness
probe. The packaged Windows app uses the enrolled worker's signed probe.
Every move session checks the owner and environment again. If authenticated
configuration advertises server execution, a paired session must read the
execution policy. The serial profile reports `unconfigured` and keeps the
ordinary move behavior. A configured primary requires the laptop probe, even
while its presence is unknown. Losing that profile blocks a pending move.

The fixture disconnects the laptop after freezing, then again at the switch.
It restarts the desktop at both points. The original scheduler stays frozen.
Electron waits for the correct freeze marker and a new laptop probe before
opening Main or lending it projects. Updating Electron after the handoff
does not replay the old frozen workspace. If a saved server disappears during
this stage, restore access to the same environment. Never clear the freeze
or start another import to make a pending move finish.

Verify that the report and routine arrive with the bot and that the routine
stays paused. Check that the test login, provider key and `.ssh` file stay on
the desktop. The completion view and choice file record counts in `omitted`.
The move skips provider and connection handoffs, saved logins, 1Password and
account-bound app events. It excludes known credential paths in bot files
and recognizable key extensions on attachments. An imported skill containing
such a file is left out as a whole and listed in the send result. This is a
path filter. Review free text, chat history, code, other file contents and
custom filenames for embedded secrets before moving.

Sign in again on Main and recreate any needed app triggers. Check new webhook
addresses and review target permissions before enabling individual routines,
calls or webhooks. A matching active automation on the server blocks the
move. The fixture does not exercise a real laptop, production accounts or
the full device-linking and recovery sequence.

### Room state, linked notes and restoring the desktop

Use only disposable homes. Include a room plan and a closed conversation.
Confirm both on Main after the switch. A membership mismatch or a conflicting
plan must stop the transfer. Link the owner on Main before copying desktop
notes. Check the note count in the separate Windows confirmation. Verify
that a conflicting destination note remains untouched.

For recovery, pause Main, turn off AGY and resolve active, queued and uncertain jobs. On the original Windows installation choose **File → Restore original desktop workspace…**. Cancel first and confirm the desktop remains frozen.

Choose **Bring back work…** and a private folder outside the workspace. OpenBot freezes Main, compares file digests and copies newer work before reopening the desktop. Verify that a missing direct message appears only once, an eligible new document or image returns and an existing desktop file keeps its original contents. The private recovery directory contains an `index.json` mapping numbered files to their original names, hashes and chat pages. It can contain sensitive material. Room history, unmatched conversations, conflicts and other portable changes remain available for review. Credential paths are excluded. An interruption during the copy keeps both workspaces protected. Retry the restore and keep the complete indexed directory. **Restore original only** skips the return copy and retains newer changes on frozen Main.

Check that Main refuses a new bot, the desktop still opens after restart, local automations are disabled and pending room schedules require review.

The [rollback tests](../../electron/own-home-rollback.node-test.mjs) drop the
Main freeze response and the desktop restore response separately. Each retry
uses the original attempt ID. The [desktop session tests](../../electron/own-home-main.node-test.mjs)
cover a restart between recording a successful recovery and clearing the
selected server. Check that a new move requires an explicit choice.

## Bots in two places, noticed

```sh
pnpm exec vitest run server/two-places.e2e.test.ts src/components/AppNotices.test.ts src/lib/notices.test.ts
node --test electron/two-places.node-test.mjs
```

`server/two-places.e2e.test.ts` runs main's own wiring for the suggestion
(`electron/two-places-main.mjs`) over the same fixture: nothing while each place
has only its untouched first bot; nothing for bots that live only where others
sign in; once this computer and the person's own server both have bots, one
suggestion names that server, the shared server is never even asked, and Not
now is remembered after the app opens again; **Bring them together** starts the
move there, and nothing is suggested while it goes.

The node tests cover the rest: a bot counts as the move would carry it, My Cloud
comes first and only while the person keeps this computer's bots here, nothing
is suggested while a move is under way, after this computer's bots were deleted,
or for a place that couldn't say, and each place is read again at most every ten
minutes unless the places changed. `src/components/AppNotices.test.ts` shows the
card once on this computer's page before any promotion, never during the welcome
or the tour, and never on a Cloud's or a server's page, which never get the bridge.

## Bots that say where another bot lives

```sh
pnpm exec vitest run server/places-elsewhere.e2e.test.ts server/places-elsewhere.test.ts server/routes/waits.test.ts
node --test electron/two-places.node-test.mjs
```

The person's app tells each of their own places (this computer, a server that
says it is theirs alone, My Cloud while awake) the names of the bots their other
places have, and nothing more: no address, id or message, and never a team's
place or one others sign in to (`PUT /api/places/elsewhere`, owner only).
`server/places-elsewhere.e2e.test.ts` checks, over the same fixture:

- before the app said anything, `coordinate_bots` to a name nowhere here answers
  no such bot and that bots work together only within one place, with the way to
  bring them together;
- once it said, a bot on the person's server asking for a bot on their computer,
  and the other way round, hears where that bot lives and the one tap that brings
  them together (**Make Garage server my home**); a typo is still no such bot;
- a server shared with others is never told and refuses to be;
- the person @mentioning that bot in a chat tells the answering bot where it
  lives, and in a room one plain line says so to the person.

The unit tests add how My Cloud's way is said, two places of theirs that are no
computer (by hand, with a backup), a bot here of the same name winning, waits
(`bot_idle`) answering the same way, and the word kept across a restart.
