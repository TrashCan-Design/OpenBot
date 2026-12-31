# Windows x64 test installer on Linux

Use an isolated Linux x64 build environment with Node 24, Python 3.11 or newer for [local speech packaging](local-voice.md#windows-x64), the workspace pnpm version, both the 32-bit and 64-bit Wine runtimes, unzip and Xvfb. Install the locked project dependencies and run the following from the repository root.

```sh
xvfb-run -a node scripts/package-windows-cross.mjs
```

This builds an unsigned per-user NSIS installer under `release`, plus the updater feed and blockmap. It never publishes. The regular native Windows workflow remains the release path. The Linux Main and AGY packages are separate builds described in the [always-on plan](../plans/always-on-openbot.md#10-one-release-two-additional-linux-artifacts).

The Windows browser and Cua files come from the pinned prebuilt releases. Cua's official ZIP includes both native SDK files. The build verifies its SHA-256 and runs the version probe under Wine before staging the executable. To reuse an already downloaded ZIP, set `OMB_CUA_WIN_ARCHIVE` to its path. The checksum check still runs. If using `OMB_ANDROID_PLATFORM_TOOLS_SOURCE`, point it at a Windows platform-tools folder containing `adb.exe`.

Check the installer against `latest.yml` and its blockmap, extract its embedded application archive, and check the executable architecture, ASAR, Cua, browser, Android tools, data libraries and packaged server. Then test installation, launch, pairing and reconnect on Windows. A Linux build cannot establish Windows desktop behavior or SmartScreen reputation.

## Three-machine pilot

Build the matching AGY runner on Linux x86-64 with the locked Rust dependencies. Use the same build environment as above with 7-Zip installed.

```sh
cargo build --locked --release --manifest-path tools/agy-server/Cargo.toml
xvfb-run -a node scripts/package-windows-cross.mjs --pilot tools/agy-server/target/release/agy-server
(cd release/0.1.161-pilot && sha256sum -c SHA256SUMS.txt)
```

The pilot build verifies the runner version and protocol, packs the current server and UI, starts an isolated Linux fixture and pins both files inside the Windows app. The output directory contains the unsigned installer, the same two Linux files, the test manifest and a checksum list. Only the installer needs to travel to the Windows test profile. Follow the [pilot setup instructions](../../deploy/always-on/README.md#unpublished-test-builds). Do not upload these files to a production update feed.

## Local verification on 30 December 2026

The 0.1.161 test build used Node 24, Electron 43.10.1 and electron-builder 26.18.0. Windows Cua 0.41.3 reported its version under Wine. A temporary Wine 32-bit prefix ran the NSIS uninstaller generator. The installer passed the repository's updater-feed validation and 7-Zip integrity test. The extracted application contained 2,561 files. Twelve native files had Windows PE headers, and the extracted server and UI entry points matched the build outputs. The archive was created from the local working tree, so these checks do not establish release provenance. A Windows installation and signed-in sessions on the target machines still require qualification.

### Pilot result

The separate OpenBot Pilot 0.1.161 installer passed the 7-Zip integrity test. Its SHA-256 was `0c7d6053a68aa649fa2fe52cde852192a01f3b314cebf9393e2371d80a694ea5`. The pilot manifest SHA-256 was `a5616349ec5328b19226d16f838b0a0bab31368521600fa781eddcda1f1102e5`. These values identify this local build only.

The extracted application contained 2,563 files. Checks covered 12 native Windows files, the Cua binaries, UI, server, packaged setup code, helper scripts and both Linux assets. The extracted Windows transport sent each role's staging request to an isolated Python process over local pipes. The fixture replaced the SSH connection, installer lock and host configuration with temporary directories. The bundled receiver verified the bytes and staged the server tree on Main and only the executable on Second. No live SSH, Windows launch, authentication or host mutation was tested.

## Three-host rehearsal on 30 December 2026

For the Ubuntu 26.04 hosts, use the unsigned installer under `release/0.1.161-rehearsal`. The earlier pilot above predates Ubuntu 26.04 support and the AGY restart fix. Keep each build with its own manifest and installation profile.

| File | SHA-256 |
| --- | --- |
| OpenBot-Pilot-0.1.161-setup.exe | `5c7ba2ce1980a5937709c0b736658d1460ab09305b810cec7558b359da3d53c7` |
| pilot.json | `9649d4a0b641812c507dbfa210dd72a38b83d1aae9f31f26983bcf6068b047ba` |
| openbot-server-linux.tar.gz | `e5364ca1f7e6e6f1a0c667f5e7251912f8cf22ab1ff314b9a797632aeecc1fda` |
| agy-server-linux-x86_64 | `f31eb9d39761db87684f1f95c3817d22e58680867c50f0e15fe270aabf3e2818` |

The extracted installer matched both Linux files, the deployment helpers and the server and UI entry points. Both SSH setup probes reported healthy Tailscale connections and no missing prerequisites. Each Linux host verified both files during staging and installed its own role under a separate rehearsal directory.

The VPS desktop passed a Firefox form test using a local HTML file. Main then used OpenBot's VPS client over its own Docker SSH connection to capture the desktop. The Main client sent that 47,095-byte PNG to the AGY runner on Tailscale. A synthetic command in Bubblewrap returned the file. Main compared every byte, confirmed one delivery and read back the acknowledgment. An unauthenticated request returned HTTP 403. AGY restarted immediately with the actual CLI selected, and the authenticated lookup of a fresh, nonexistent job returned HTTP 404. The temporary command and override were removed.

This exercise used an isolated service account on each host. Windows installation and pairing, owner enrollment, account sign-in, paid inference and workspace migration remain untested. The direct VPS key permits Docker transport with root-equivalent access to the dedicated VPS. Keep that key separate from production credentials.
