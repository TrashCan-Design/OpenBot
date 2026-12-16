# Native prerequisite evidence — 3 December 2026

Native activation remains blocked. This record combines measured archive inspection with independent source and byte review. Neither binary was executed. No native runtime pin, manifest, provider, image layer or packaging was activated. Source observations do not establish binary behavior; archive hashes do not establish source provenance or runtime readiness.

## Archive acquisition and static identity checkpoint

Completed 3 December 2026. Scope: exact standard Linux x86-64 release asset acquisition, archive safety inspection and static ELF parsing only. **Neither binary was executed. No repository pin, manifest, staging/package, provider, image layer or activation was changed. This does not pass the native prerequisite gate.**

## Acquisition and recorded expectation

Primary release: [Obscura v0.2.8](https://github.com/h4ckf0r0day/obscura/releases/tag/v0.2.8). Fresh primary metadata queried with `gh api repos/h4ckf0r0day/obscura/releases/tags/v0.2.8` before download. Asset ID **813905677**; exact asset [obscura-x86_64-linux.tar.gz](https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.8/obscura-x86_64-linux.tar.gz). Metadata observed at 2026-12-03T11:58:10Z.

Before retrieving bytes, recorded expected size **72326697 bytes** and publisher API digest **sha256:f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec** to private expected.json. Actual download completed at 2026-12-03T11:58:14Z. Measured **72326697 bytes**, SHA-256 **f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec**. Both match exactly. Acquisition used HTTPS streaming into an exclusively created0600 file, capped at expected byte count; metadata expectation was not inferred from downloaded bytes.

This proves measured bytes match published asset metadata. Publisher-provided hashes are not independent attestation of source/build identity or safety. Independent follow-up explained the changelog difference as sponsor-only commits and verified a consistent contextual build/publish chain; see the provenance reconciliation below. There was no execution, reported-version probe, CLI/CDP launch, network behavior test, storage injection test or egress qualification.

## Private artifact location and safety

Artifact directory: **/tmp/openbot-obscura-bytes-u9n9cg5v**, mode0700. `extracted/` also mode0700. All extracted files deliberately stored mode0600, despite archive executable mode0755, to avoid accidental execution. No binaries are installed on PATH or copied into the repository/guest. Retain this exact path for independent read-only byte/layout review; do not treat the temporary location as a distribution or release artifact.

Validated every tar member before extraction. Rejected absolute names, slash-component traversal/noncanonical names, backslashes/NULs, duplicates, links, directories/devices/special entries; bounded member count≤64, each member≤512MiB and total expanded bytes≤1GiB. The actual archive has exactly **two regular root files**, no PAX entries, **157538472 expanded bytes**, no absolute/traversal/duplicate/link/device entries. Extraction manually copied only those inspected regular members using exclusive/no-follow0600 creation; no tar extractall or archive permissions/ownership application.

| Member | Extracted bytes | Archive mode / owner | Measured extracted SHA-256 |
| --- | ---: | --- | --- |
| obscura | 81284184 | 0o755 / 1001:1001 | `5d12335cce2dcee0d70c890210108f71d1ff283fd6698f772d3a796bc448807c` |
| obscura-worker | 76254288 | 0o755 / 1001:1001 | `89eb5d3e4edb2e8ac048972e31bd2cbeaf753341a1e3491f7ff7f173e0e38179` |

## Static executable identity

Used host `file -b` and `readelf -h/-l/-d/-n` only; all parser invocations exited0. Did not invoke the binaries, an interpreter against them, or ldd.

Both inspected members are stripped little-endian **ELF64 x86-64 PIE**, GNU/Linux ABI with minimum OS indication3.2.0, dynamically linked through `/lib64/ld-linux-x86-64.so.2`. Both advertise NEEDED `libgcc_s.so.1`, `libm.so.6`, `libc.so.6` and `ld-linux-x86-64.so.2`. No RPATH/RUNPATH was reported by the static dynamic-section listing. These are declared dependencies, not proof of guest compatibility or runtime loading.

- obscura build ID: `0cf9e80ff30afa1b4a9e75668bde1077e7887d7e`.
- obscura-worker build ID: `057da388772611c001102378c46a6985ab3dcedc`.

This establishes file format, architecture, paired archive layout and exact file-byte identities. It does not establish actual executable-reported version, worker protocol, benign behavior or corresponding source commit.

## License inventory and provenance evidence

The measured standard archive contains only the two ELF files: **no LICENSE, NOTICE or dependency-license inventory is present**. Separate pinned source LICENSE is Apache-2.0 (blob b09cd7856d58590578ee1a4f3ad45d1310a97f87); that source text was inspected during provenance discovery, not included by this archive. Review all required attribution/dependency notices and exact source-to-asset relationship before a packaging decision. Do not claim this two-member archive alone satisfies OpenBot's license inventory gate.

Independent source review confirmed v0.2.8 deferred isolated-world and getCookies URL-scope incompatibilities. Discovery also found corresponding v0.2.6 code. Downloaded-byte matching does not resolve them; actual private runtime qualification remains required. No native injection path was chosen or activated.

## Limitations in requested six fields

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Source-to-asset evidence strength | High | Contextual review complete; stronger proof conditional | Publisher digest and retained tag-build-publish chain agree. No signed or reproducible-build binding was obtained. | Retain exact reviewed identities and seek stronger evidence when available. | Calling contextual evidence cryptographic proof or native readiness would overstate the result. |
| Missing archive license inventory | High for packaging | Solvable with verified inventory | Archive has exactly two binaries and no license/notice/dependency inventory. | Retain verified source license and review/assemble applicable dependency notices tied to actual release build. | Shipping solely the archive would leave licensing qualification incomplete; no package activation authorized. |
| Runtime/native contract | Critical for activation | Requires further qualification | No binary execution, CLI/CDP/worker/storage/egress/hardened Qt behavior tested. Source-level isolation/cookie-scope findings remain open. | Independently audit and run exact reviewed binaries in disposable hardened private fixtures only after provenance review; verify safe injection or compatible implementation. | Mocks, main-world script injection, unscoped cookie access or widened privileges cannot close the gate and may violate secret boundaries. |
| Temporary evidence retention | Medium | Solvable | Archive and evidence live in private /tmp; availability may not survive executor restart. | Preserve measured identities and meaningful results in a committed report; use authorized durable artifact storage when needed. | Temporary paths are fine for current review but cannot serve as a permanent download endpoint or prove future reproducibility by themselves. |

## Evidence files

- `/tmp/openbot-resume-evidence/native-artifact-path`: exact private artifact directory.
- Private directory `expected.json`: recorded fresh primary metadata before acquisition.
- `actual.json`: measured archive size/hash and no-execution statement.
- `archive-inspection.json`: complete validated member list, sizes, modes and file hashes.
- `static-identity.txt`: complete `file`/`readelf` results and exit statuses.
- Archive `obscura-x86_64-linux.tar.gz` and non-executable extracted pair.
- `/tmp/openbot-resume-evidence/native-provenance.md`: primary source references and provisional architectural findings.

Independent reviewer should rehash exact archive/files, inspect complete manifest/static evidence, reconcile source identity and evaluate native-gate implications. No claim of full native qualification follows from this limited task.

## Independent native source review — Obscura v0.2.8

Read-only review on 3 December2026. No repository edits, native executable downloads, native execution, pins, container/image activation or OpenMausBot inspection. Sources retrieved through GitHub API as raw text; local copies under `/tmp/openbot-resume-evidence/obscura-review/`.

## Identity and level of proof

GitHub API `repos/h4ckf0r0day/obscura/git/ref/tags/v0.2.8` independently returned commit `2a79d28c6cca58949a96f54c859be32d075ee3e2` (lightweight tag, object type commit). Every source read used this exact commit, not a moving branch. The separate discovery report native-provenance.md records a release-body changelog endpoint6c8cf1952398be10db7b6260c978a4001d9bd2b5, which differs from the independently read tag identity. A subsequent independent review explained the difference as two sponsor-only commits and checked the retained workflow chain; see reconciliation below. Findings here apply to the exact2a79d28 source only, never assumed released binary contents. This proves source findings for that identity only. It does not prove any release archive matches it, binary provenance, native runtime, hardened Qt or egress behavior.

Frozen OpenBot `imp_update.txt` requires verified native safe cookie/storage injection preferentially; otherwise exact target-scoped restricted CDP and origin-bound isolated world `openbot_auth_vault`. It prohibits silently using the page world or widening privileges.

## Finding1: frozen deferred isolated-world CDP hydration is incompatible with reviewed source

OpenBot `server/browser/auth-vault.ts:202-207` installs storage using `Page.addScriptToEvaluateOnNewDocument` with exact `worldName` and no `runImmediately`. It accepts that method only with exactly source/worldName at217-218.

[Obscura CDP page handler](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-cdp/src/domains/page.rs#L1618) reads source and runImmediately; it rejects nonempty worldName only when runImmediately=true (1621-1624), then stores only identifier/source(1647-1648), keyed by page(1649), and forwards source strings to the page(1650-1651). Deferred worldName is discarded.

[Dispatch storage and forwarding](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-cdp/src/dispatch.rs#L370) keeps tuples `(identifier,source)` at85 and extracts only sources at370-374. Page/Network domains dispatch directly to these handlers at905/923.

[Browser navigation execution](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-browser/src/page.rs#L2820) executes preload source via the same page `self.js` runtime before page scripts(2825-2831). `set_preload_scripts`5331-5333 stores strings; immediate `execute_preload_script`5182-5187 also uses page js. The source's own immediate-script test atCDP page2280-2285 explicitly notes named worlds share main global and refuses isolated immediate script.

Conclusion: a successful deferred CDP registration is not isolation proof; this reviewed implementation silently loses the world name. Current frozen fallback cannot be approved against this source. Do not remove worldName, use page-world Runtime.evaluate or broaden ObscuraHydrationCdp to work around it.

## Finding2: Network.getCookies URL parameter is ignored

[Network handler](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-cdp/src/domains/network.rs#L65) handles getCookies/getAllCookies together and returns `cookie_jar_for(...).get_all_cookies()` without reading urls(65-68). `cookie_jar_for`21-24 selects attached page context or default context. Scope is browser context, not requested URL. SetCookies76-85 imports into that same selected jar.

OpenBot auth-vault314 asks exactly `[targetUrl]`, and its wrapper validates request arguments217. The wrapper does not filter the returned cookie array before returning it; hydration then validates/counts expected tuple/value/security and matchesUrl at315-326. Those expected-cookie checks do not make the native getCookies operation URL-scoped. Fresh target alone is not proof its browser-context jar lacks unrelated cookies.

Conclusion: this native handler differs from the frozen target-read semantic. Actual adapter isolation/scoping and native cookie verification remain required; no permission to use Network.getAllCookies or expose raw jar to model-facing code follows. Storage.getCookies is also whole jar and outside frozen capability; it is not an allowed workaround.

## Alternative found: native profile seeding exists, unqualified

[Official persistence documentation](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/docs/Persist-cookies-and-storage.md) describes `--storage-dir`, cookies.json and per-origin localStorage/*.json. This is a real alternate native mechanism to investigate, so the findings above do NOT establish that all safe native hydration is impossible.

[CLI serve wiring](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-cli/src/main.rs#L486) merges storage_dir at504. Single-worker branch568-580 forwards it to CDP server. Multi-worker branch553-566 does not forward storage_dir to run_multi_worker_serve: profile behavior must not be assumed identical across worker modes.

[CDP server startup](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-cdp/src/server.rs#L590) builds BrowserContext with storage_dir before connections; comments/implementation590-607 distinguish immutable startup snapshot and merged persistence. Connections clone a context, so one cannot assume later connection sees prior live connection mutations. These are source observations, not runtime acceptance.

[BrowserContext import](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-browser/src/context.rs#L164) loads cookies164-175 and local storage201-203 before returning context. Local files81-112 must deserialize `{origin,entries:[[key,value],...]}`; canonical origin/size/storage budgets enforced, bad files logged and skipped. Startup load errors do not fail closed: an adapter must independently validate expected import rather than infer success from process readiness.

[Cookie persisted format/import](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-net/src/cookies.rs#L629) loads flattened CookieInfo with explicit hostOnly (PersistedCookie683-690); absent hostOnly defaults false639-640. Field names are httpOnly/sameSite(674-678), not documentation prose snake-case. Session/expiry translation requires care: import339+ treats expires0 as deletion; represent preserved session state using actual supported null/negative semantics and prove it on verified binary. Import count is input count, not proof every record retained. Cookie import314+ validates prefixes/SameSite and may silently drop records.

A potential frozen-contract native path would seed a fresh private process/profile before startup with validated target-origin storage and target-matching cookies, explicit hostOnly and correct session encoding, verify actual state/security/egress, retain encrypted Vault authority, and clean up only owned resources. File names, limits, permissions, corruption behavior, cross-bot/audience boundaries, logout deletion and native reflection must all be qualified; this review authorizes no activation or public new raw transport. No production provider is supplied by these source observations.

## Gate status and completion path

Source compatibility blocker: reviewed v0.2.8 fallback CDP world isolation/URL-cookie semantics do not satisfy the current contract. This is distinct from Codespaces dependency/runner availability.

Still absent proof: independently reviewed exact archive bytes/sizes/hashes/executable-worker identities/licenses; actual native safe profile injection and cookie/localStorage semantics; hardened Qutebrowser/Qt startup; actual egress refusal; guest lifecycle/ports/tunnels and packaging/platform acceptance. No native readiness claim.

Next: evaluate verified native profile seeding before deciding a contract change is needed; alternatively select a reviewed version whose source and actual binary implement required CDP semantics. Preserve frozen capability; never fake a ready provider, fabricate pins or silently inject page-world scripts. Re-run independent source/binary review and actual isolated tests before native/image/package activation.

## Reconciliation: MCP importer is a different, currently unsuitable candidate

Independently retrieved [exact MCP source](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/crates/obscura-mcp/src/lib.rs#L2394), stored locally as obscura-review/mcp-lib.rs. `browser_set_storage_state` dispatches to tool_set_storage_state at863. It parses/validates canonical HTTP origins2396-2408, parses cookies2414-2426, then mutates localStorage entry-by-entry2430 onward. Quota failure explicitly reports partial restoration; already-applied entries remain, and cookie import follows storage mutation2446. This is not atomic Vault hydration, nor a target-only model-facing capability.

Additional source concern: importer builds CookieInfo without hostOnly and calls set_cookies_from_cdp(parsed), whose cookie implementation289-291 supplies false for every host_only value. Ordinary dotless-domain host-only cookies therefore are not guaranteed exact-host scope by this path; CookieJar has separate suffix/prefix behavior, but no original ordinary hostOnly bit reaches it. Importer also reads snake-case http_only/same_site2419-2420, while persistent cookie JSON uses httpOnly/sameSite. These formats are not interchangeable. Broad MCP tool declaration is not authorization to expose it to a model, use its separate BrowserState as CDP context, or claim safe import.

The private pre-start `--storage-dir` candidate differs: persisted cookie format explicitly carries hostOnly; profiles can be prepared before native startup without executing a page script or partial in-process MCP state mutation. That makes it eligible for further investigation under frozen preference, not a qualified solution. It still needs exact owned fresh-profile handling, full validate-before-write, imported-state verification, native process/context binding and lifecycle cleanup, compatible storage/session limits and real egress proof. Neither candidate establishes actual native hydration, isolation or egress qualification.

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Deferred named-world CDP semantics | Critical | Conditional; reviewed source does not satisfy fallback | worldName is dropped and source runs in page runtime. | Verified compatible native import or reviewed version implementing true isolation; real binary proof. | Page-world injection violates frozen secret-isolation contract. |
| URL cookie-read scope | High | Conditional | getCookies ignores urls and returns context jar. | Qualify native target/context isolation and scoped verification on exact binary. | Request-argument validation alone can disclose unrelated origin cookies. |
| MCP importer state correctness | High | Conditional; current path not qualified | Partial storage mutation, lost ordinary hostOnly flag and different field schema. | Prefer independently validated native profile mechanism or reviewed safe native importer. | Exposing broad MCP state tools or dropping hostOnly risks secret exposure/cross-subdomain leakage. |
| Source/asset evidence | High | Contextually reviewed; runtime proof pending | Exact archive and tag-build-publish evidence agree; no signed/reproduced binding obtained. | Preserve measured identities and continue disposable qualification. | Contextual evidence cannot substitute for runtime proof. |
| Native profile/runtime proof | High | Conditional; pending actual tests | Disk import source exists but errors may log-and-skip; worker/connection semantics differ. | Fresh private validated seed, exact native process, readback and security/egress tests. | Treating source/API success as readiness fabricates qualification. |

## Independent archive rehash/static review — same day follow-up

This follow-up independently inspected bytes the acquisition owner downloaded into `/tmp/openbot-obscura-bytes-u9n9cg5v`; the preceding no-download statement describes the initial source review. I downloaded no additional executable bytes and executed neither binary. All parsed extracted executables remain mode0600; artifact and extracted directories mode0700. Host `file`/`readelf` and Python hash/tar/header readers only.

Fresh primary GitHub asset API `repos/h4ckf0r0day/obscura/releases/assets/813905677` returned the standard `obscura-x86_64-linux.tar.gz`, size72326697 and digest sha256:f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec. Independently streamed archive rehash returned exactly that size/hash. This verifies publisher-metadata match, not independent source/build attestation.

Inspected every tar member, exactly two regular root files, no PAX data/links/traversal/special entries, total157538472 expanded bytes. Independently compared each tar member byte hash to the already extracted0600 file:

| Member | Bytes | Independent SHA256 |
| --- | ---: | --- |
| obscura | 81284184 | 5d12335cce2dcee0d70c890210108f71d1ff283fd6698f772d3a796bc448807c |
| obscura-worker | 76254288 | 89eb5d3e4edb2e8ac048972e31bd2cbeaf753341a1e3491f7ff7f173e0e38179 |

Both have ELF64 little-endian headers, machine62(x86_64), type3(PIE). Independent `file` reports stripped GNU/Linux3.2.0 x86-64 dynamic ELF with `/lib64/ld-linux-x86-64.so.2`; build IDs match the acquisition report(0cf9e80ff30afa1b4a9e75668bde1077e7887d7e and057da388772611c001102378c46a6985ab3dcedc). Independent `readelf -d` lists libgcc_s.so.1,libm.so.6,libc.so.6,ld-linux-x86-64.so.2 for each and no RPATH/RUNPATH. These static facts do not prove guest ABI compatibility, runtime version or benign behavior. ldd was not used.

No LICENSE/NOTICE/dependency-license members exist: exactly two ELFs. Source Apache-2.0 text alone does not establish release dependency inventory or packaging qualification. The archive's own executable mode0755 was not applied during manual extraction. Review confirms inspected member bytes/layout/hash and static identities agree with native-bytes.md; no extraction implementation code was audited, so this is independent result verification rather than certification of every acquisition-tool step.

Disposition: measured bytes/static identity checkpoint passes. Independent follow-up explained the source-tag/release-body difference and verified contextual workflow evidence, as detailed below. The source semantic blockers and native injection/egress/hardened Qt/platform gates remain open. No binary execution, installation, native pins, manifests, repository edits, provider/image/package activation or release qualification follows.

## Source and release provenance reconciliation

Read-only investigation completed 3 December 2026. No binary was executed; no OpenBot source/pin/manifest/image/package/provider activation or GitHub state changed. Only the user-approved h4ckf0r0day/obscura repository was inspected, never OpenMausBot upstream. Existing downloaded archive was retained unchanged. Downloaded additional SHA256SUMS text only (2172bytes), not another binary archive.

**Outcome:** The tag-versus-release-body discrepancy is explained by two sponsor-documentation commits, with no build/runtime source difference. A successful immutable-head release workflow and retained build/publish logs provide a consistent contextual source-to-publication chain for tag commit `2a79d28c6cca58949a96f54c859be32d075ee3e2`. No signed artifact attestation or still-downloadable workflow artifact could be obtained for independent cryptographic source-to-exact-archive binding. Do not conflate this contextual evidence with an attested/reproduced build or with native readiness. Independent review confirmed the narrow discrepancy is explained and the contextual chain is consistent, retaining the stated evidence limits.

## Exact source references

- [Tag reference API](https://api.github.com/repos/h4ckf0r0day/obscura/git/ref/tags/v0.2.8) identifies direct commit `2a79d28c6cca58949a96f54c859be32d075ee3e2`.
- [Exact tag commit](https://github.com/h4ckf0r0day/obscura/commit/2a79d28c6cca58949a96f54c859be32d075ee3e2): subject Added sponsor, committed 2026-11-30T17:44:24Z, tree `43b35b273b9bbfa0270dd3fc6159abc69edf72f2`. API commit signature verification reports verified/valid. A verified source commit signature is not an artifact build attestation.
- [Release metadata](https://api.github.com/repos/h4ckf0r0day/obscura/releases/tags/v0.2.8): release ID463736485, target_commitish main, published2026-11-30T17:51:53Z, updated18:28:51Z. The mutable target_commitish name alone is not an exact source identity.
- [Release-body changelog endpoint](https://github.com/h4ckf0r0day/obscura/commit/6c8cf1952398be10db7b6260c978a4001d9bd2b5): docs: simplify README introduction (#1732), committed2026-11-30T17:12:01Z, tree `a61292bc9f58793b8f7249edd0e39d73efe4cdba`.
- [Exact comparison](https://github.com/h4ckf0r0day/obscura/compare/6c8cf1952398be10db7b6260c978a4001d9bd2b5...2a79d28c6cca58949a96f54c859be32d075ee3e2): tag is ahead by two commits, behind by zero. Intermediate `8025daa779273f468c079e6c46ce279aa5edf6c6` adds assets/sponsors/ipstar.png; final tag commit adds the README sponsor entry. API comparison reports only README.md and assets/sponsors/ipstar.png changed. No Cargo files, runtime code, release workflow or packaging script differs across those endpoints.

Inference: The release body's changelog URL stops before two non-runtime sponsor changes. It is not evidence that the inspected runtime source belongs to a different implementation. This resolves the narrow source-content discrepancy; it does not independently prove the release archive was produced from either source tree.

## Retained Actions chain

[Release run46478012799](https://github.com/h4ckf0r0day/obscura/actions/runs/46478012799), attempt1:

- Event push, head_branch v0.2.8, immutable head_sha `2a79d28c6cca58949a96f54c859be32d075ee3e2`.
- Workflow path .github/workflows/release.yml; created2026-11-30T17:51:55Z, updated18:28:53Z, completed/success.
- [Linux x86-64 build job142057792714](https://github.com/h4ckf0r0day/obscura/actions/runs/46478012799/job/142057792714) completed success,17:52:42–18:08:51Z. Retained log confirms checkout and git log -1 returning exact2a79d28c... at17:52:46Z.
- Build log records packaging standard archive with the two staged executable names and artifact upload `release-obscura-x86_64-linux`, ID15407646507, size319093273bytes. SHA256 of the **Actions artifact ZIP container**, not the standard release tar.gz, is `dd377088ea78ee13ae7d8f3c24119e41dc7d1c5c4950750096abb2edc1a2c19c`.
- [Publish job142080799292](https://github.com/h4ckf0r0day/obscura/actions/runs/46478012799/job/142080799292) completed success,18:28:19–18:28:53Z. Retained log names run-id46478012799, artifact ID15407646507 and matching expected artifact ZIP digest. Download action configuration is digest-mismatch:error; logged measured download digest matches exactly at18:28:32Z, then it reports success.
- Publish log records generation of SHA256SUMS from dist contents and upload of standard obscura-x86_64-linux.tar.gz at18:28:38Z, successful completion18:28:47Z.
- [Release asset metadata](https://api.github.com/repos/h4ckf0r0day/obscura/releases/assets/813905677) identifies standard Linux archive ID813905677, created18:28:38Z, updated18:28:47Z, uploader github-actions[bot], size72326697bytes and digest `sha256:f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec`. This timing agrees with publish logs.

The [workflow at exact tag commit](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/.github/workflows/release.yml#L1) triggers release publication only on v* tag push; manual validation cannot publish. Build [checkout at line57](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/.github/workflows/release.yml#L57) uses a SHA-pinned checkout action with persist-credentials:false and no alternative ref. The [publish section at line361](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/.github/workflows/release.yml#L361) consumes same-run release-* artifacts and uploads dist files through a pinned action. Source workflow/log inspection did not reveal an artifact-attestation step or attestation/id-token permission grant.

These records support association with tag source2a79d28... under trust in GitHub's metadata/logs and the publisher's workflow. They are not a local reproducible-build comparison or a signed statement whose subject is the measured release archive digest.

## Exact-byte checksum cross-check

Previously measured private archive in `/tmp/openbot-obscura-bytes-u9n9cg5v` is72326697bytes, SHA256 `f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec`; see native-bytes.md.

Downloaded [SHA256SUMS text](https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.8/SHA256SUMS). Measured2172bytes, SHA256 `db495a10e82ec9639d548991ba7219c307106a02717e8c072ee5ae83c0a58eb7`, matching its API digest. Its standard Linux archive entry equals the already measured archive SHA256 exactly. This is additional consistency evidence from the same publisher, not an independent cryptographic source attestation. Never confuse the Actions ZIP digest dd377... with release tar.gz digest f651....

## Attestation and retained artifact availability

- [Exact-digest attestation endpoint](https://api.github.com/repos/h4ckf0r0day/obscura/attestations/sha256:f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec) returned HTTP404 through gh api, exit1.
- `gh attestation download <exact-private-archive> --repo h4ckf0r0day/obscura` also returned404 for the measured digest, exit1; no attestation bundle was obtained. This describes current access/result, not proof that no attestation exists in any other channel.
- [Run artifacts endpoint](https://api.github.com/repos/h4ckf0r0day/obscura/actions/runs/46478012799/artifacts?per_page=100) returned no artifacts. [Known Linux artifact metadata endpoint](https://api.github.com/repos/h4ckf0r0day/obscura/actions/artifacts/15407646507) returned404.
- [Source upload retention at line248](https://github.com/h4ckf0r0day/obscura/blob/2a79d28c6cca58949a96f54c859be32d075ee3e2/.github/workflows/release.yml#L248) is one day; query is3December, more than one day after30November publication. Expiry is consistent with the observed absence, but API404 alone does not establish its exact deletion history.
- Therefore the retained build artifact cannot currently be independently downloaded/rehash-compared with the release tarball using this route. No alternative token, hidden endpoint, policy bypass or publisher mutation was attempted.

## Current disposition and exact remaining block

The earlier tag/changelog warning can be narrowed: **two sponsor-only commits explain the content difference, and the retained tag-triggered workflow/log chain points to exact source2a79d28c...**. Do not continue to imply unexplained runtime-source divergence merely from the shorter changelog link.

The remaining provenance limitation is narrower and concrete: **no obtainable signed artifact attestation or surviving same-run build artifact permits independent cryptographic binding of the measured release tar.gz digest to reviewed source/build inputs**. The coordinator accepts the independently reviewed byte identity and contextual chain as sufficient to continue bounded disposable qualification of these exact bytes. This activates no repository pin and does not pass the full native prerequisite gate. A signed attestation is not a newly imposed user requirement. Native runtime gates remain open regardless: source-level isolated-world/cookie-scope incompatibilities, actual CLI/worker/CDP/state/egress behavior, hardened Qt, license inventory and platform acceptance are not resolved by this task.

## Limitations in requested six fields

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Exact archive source attestation unavailable | High for provenance review | Conditional on additional evidence or review decision | GitHub/log chain is consistent, but measured release tarball has no obtainable attestation bundle; exact-digest queries return404. | Independent reviewer assesses retained chain and seeks publisher attestation or a reproducible exact-source build if stricter binding is required. | Treating contextual logs/checksums as a verified cryptographic source attestation would overstate evidence; do not fabricate it or activate automatically. |
| Expired workflow artifact route | Medium for independent comparison | Requires retained publisher/build evidence | Run artifact listing is empty; known artifact endpoint404; workflow declares one-day retention. | Obtain an authorized durable artifact/provenance record or compare a reviewed reproducible build. | Release archive checksums still verify downloaded-byte identity, but cannot recover an expired build artifact or prove source by themselves. |
| Native architectural/runtime qualification | Critical for activation | Conditional on a compatible verified implementation | Provenance investigation does not repair isolated-world/cookie-scope source findings or establish real execution/egress/hardened Qt behavior. | Finish independent source review, safe native injection feasibility and disposable exact-binary/guest acceptance. | Main-world injection, broad cookie access, fake provider readiness or privileged guest bypass violates frozen gates; no activation. |

## Durable facts and temporary evidence

All investigation evidence is outside the repository under `/tmp/openbot-resume-evidence/`:

- native-source-release.json; native-source-commit-tag.json; native-source-commit-changelog.json; native-source-compare.json.
- native-source-runs-tag.json; native-source-runs-changelog.json; native-source-run.json; native-source-jobs.json; native-source-checks-tag.json.
- native-source-artifacts.json; native-source-artifact-linux.json; native-source-attestations.json; native-attestation-download.log.
- native-source-linux-build.log and native-source-publish.log: captured logs with ANSI/control characters stripped before inspection. GitHub token values were already masked by the publisher logs; no credential environment was printed or transmitted.
- obscura-v028-SHA256SUMS.txt: exact downloaded checksum text.
- native-provenance.md and native-bytes.md: earlier source and archive measurements; this report refines their once-unresolved changelog discrepancy, without altering those dated reports or claiming runtime success.

Retain meaningful results in a committed report/handoff after independent review. Temporary file availability is not permanent provenance storage.
