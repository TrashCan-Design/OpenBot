# OpenBot

OpenBot is a local-first desktop app for a team of AI agents. This is the
[`TrashCan-Design/OpenBot`](https://github.com/TrashCan-Design/OpenBot) fork of
[`milind-soni/OpenMausBot`](https://github.com/milind-soni/OpenMausBot).
The original authors and contributors retain their attribution in [NOTICE](NOTICE)
and [LICENSE](LICENSE).

Each bot can use an installed agent CLI or a configured model provider.
OpenBot keeps tasks, conversations and settings on the machine running its
server. The desktop app can run that server locally or pair to one you
operate. Existing data and application identifiers survive upgrades.

For the current release, start with the [maintainer handoff](handoff.txt),
[product map](context.md) and [working agreement](inference.txt).

## Run from source

Use Node 24 or newer and the pnpm version pinned in `package.json`.
Configure a provider or sign in to an installed agent CLI to run a bot.

```sh
git clone https://github.com/TrashCan-Design/OpenBot.git
cd OpenBot
pnpm install --frozen-lockfile
pnpm dev:server
```

In a second terminal, run `pnpm dev`. For Electron, run `pnpm dev:desktop` in a
third terminal. Keep the default harness address `127.0.0.1:8799` private.

- To keep work running when your laptop sleeps, see [self-hosting](docs/self-hosting.md)
  and [server deployment](docs/deploy-vps.md).
- To give bots a Linux desktop over SSH, see [Bring your own VPS](docs/byo-vps.md).
  The OpenBot server and model processes stay on their original host.
- For [scheduled room edits](docs/plans/always-on-openbot.md#editing-a-scheduled-room-message)
  and [execution history](docs/plans/always-on-openbot.md#reviewing-a-held-laptop-task),
  see the owner guide for web and [Android](android/README.md).

## Windows releases and updates

[Package Windows](.github/workflows/package-win.yml) builds an x64 installer
on pushes to the listed release branches, including `release/0.1.159`, and
to `codex/windows-installer`. Its publish job requires a push to the latter
branch in `TrashCan-Design/OpenBot`. A release branch build alone does not
publish an update.

The separate [Windows release workflow](.github/workflows/openbot-windows-release.yml)
checks for a version change on `main` when `package.json` changes. It also
supports manual dispatch with the same fork and branch guard. Check the
actual release for `OpenBot-<version>-setup.exe` and `latest.yml`.

Installed desktop copies check the fork's release feed and display an update
control when a newer version is available. The installer is currently unsigned;
Windows may display its unknown-publisher warning. The updater requires a
public release and a higher version than the installed copy.

## External services

There is no MausBot-hosted Cloud subscription in this fork. Local chat and
self-hosted pairing do not require a Cloud account. Optional integrations,
including model providers, Composio, speech providers, Cloudflare Tunnel, and
PostHog analytics, can contact their respective services when configured or
enabled. Analytics are off by default. The packaging scripts still fetch
verified, pinned upstream native browser and computer-use components; consult
their provenance records under `third_party/` before distributing a build.

When a paired owner [checks a public branch](docs/plans/always-on-openbot.md#checking-a-public-github-branch),
the server sends the repository and branch names to GitHub without credentials.
It compares the expected commit locally.

## Checks

```sh
pnpm typecheck
pnpm test
pnpm build
```

Use [isolated fixtures](docs/verification/README.md) for server and conversation
checks. See [upstream sync](docs/upstream-sync.md) for the review of official changes.

## License

[Apache License 2.0](LICENSE) applies except to `enterprise/`, which has its
[own license](enterprise/LICENSE). Copyright and third-party notices are in
[NOTICE](NOTICE) and the corresponding `third_party/` directories.
