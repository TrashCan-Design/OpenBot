# German credential-card verification — 3 December 2026

Phase 5h supplies six missing German resources used by the existing mailbox credential-card helper and tests their actual library behavior. This follows locally committed Phase 5g `2c69725363272c0892c0812dd3d9e8593ffc20d4`, tree `c15cd85cdd6d9ed91dfef5764baaefb178c70c7b`. The last verified published release remains Phase 5f `f63550aa2a4348cad989360ea8e08882cb2d80fa`, tree `0908b7831387ae7a8cd2555f7efd3a60208bb956`. Package version remains 0.1.144. Local completion of this focused subset is separate from publication, full-suite success and release qualification.

## Problem and change

The complete locale guard failed at the German-key-presence assertion in `src/locales/server-lines.test.ts`, because six English `server.connect.email*` keys had no German translations. All six have live callers in `server/host/secret-cards.ts`; this was not an unused-key or server-pairing problem. German now supplies the mailbox label/password placeholder/security note and the outgoing-server label/password placeholder/security note, preserving exact bot/address placeholder multiplicities and the credential-secrecy meaning.

The existing test fixture accepts an optional language through its existing threadLanguage seam. Four new cases exercise German incoming and outgoing card fields/interpolation, successful credential save/check, one-time resumption, duplicate refusal and password secrecy, plus missing-adapter refusal/no-card/no-resume in English and German. The real production card library runs against synthetic test adapters; no real mailbox/account is contacted. Current production creates secretCards without an email adapter and continues to refuse these requests with403. This resource correction does not activate mailbox wiring, SMTP/account sign-in or hosted services.

The builder owns only `src/locales/de.json` and `server/host/secret-cards.test.ts`. All other catalogs, locale registration, production source and existing assertions/timeouts/skips remain unchanged. CONTRIBUTING/localization instructions reserve hashes for newly translated keys for release, so source-hashes.json was deliberately excluded. All sixteen catalog identities remain intact; the other partial overlays retain their intended English fallback.

## Actual execution and iterative review

| Check | Actual result |
| --- | --- |
| Pre-edit complete two-suite baseline | 37 passed, one failed, zero skipped; exit1. The sole failure was the six missing German entries. |
| Initial complete corrected two-suite run | 42 passed, zero failed/skipped; exit0. This historical revision preceded the review correction below. |
| Independent adversarial review | Found a regression-coverage gap: duplicate409 assertions alone did not prove that connect/checkOutgoing was not called again before refusal. No current production defect was alleged. |
| Corrected complete two-suite rerun | 42 passed, zero failed/skipped; exit0: eight locale/server-line cases and34 secret-card cases. |
| Independent re-review | Clear for exact final hashes; independently recounted every corrected assertion and traced actual card/adapter/refusal paths. |
| Deterministic i18n check | Passed, exit0, exactly16 catalogs/7287 English strings. Translation bytes did not change during the test-only review correction. |

Both new German save flows now reassert the exact adapter-call arrays after duplicate409, one resumption, the sole original secret-card ID and absence of the password from all cards/messages/resumptions. A misplaced refusal after a repeated adapter side effect would fail these cases. Earlier passing runs remain distinct historical results, not retroactively stronger coverage.

```sh
pnpm exec vitest run src/locales/server-lines.test.ts server/host/secret-cards.test.ts
pnpm i18n:check
```

Actual invocations retained verbose/JSON assertion reports and used fresh private HOME/XDG paths, explicit credential-free environment, Node24.22.2/pnpm10.33.0, ordinary `/tmp`, verified private Corepack cache and the 4096MiB Node heap. No CI flag, retry, timeout increase or live app/data/account/profile was used. Commands, baseline/final/review-correction logs and complete assertions are retained in `/workspaces/.openbot-verification/restart-1950-audit/german-resources`; independent initial/final reviews are in `/workspaces/.openbot-verification/restart-1950-tests/resume-2127/locale-review`.

| Final reviewed source | SHA-256 |
| --- | --- |
| `src/locales/de.json` | `433ca921968aa08b3f2c4bf84ecd6e4c000a4be6b501213f9d594266dc2d5643` |
| `server/host/secret-cards.test.ts` | `13d2293365efe828e1882ec478417215d7029a324f65c1bde06ff85d05ca52c6` |

Independent review byte-compared the other catalogs/source-hash record/registry and four production files against the unchanged baseline, including secret-cards and index wiring. Counts from separate runs overlap; do not add them into a unique total. These library cases do not prove rendered UI, actual mailbox connectivity, native browser, platform or full-chain behavior.

## Publication and remaining qualification

Four normal push attempts have failed during typecheck with143; no successful publication beyond f635 is established. Signals-only tracing on the last two attempts recorded an initial SIGTERM with SI_USER, si_pid0 (sender outside the visible PID namespace) and si_uid61876. Exact external actor/policy remains unknown. The ordinary-priority retry, after native fixture load was held, failed during server typecheck at peak sampled process RSS2899292KiB. Cgroup OOM counters were zero. Do not label this a TypeScript diagnostic, kernel OOM, test-induced signal or successful gate without evidence. No hook bypass occurred. Source/checkpoints are retained locally and in a verified private Git bundle; retry normal gates after a meaningful executor/load change.

The unchanged full `pnpm test` continues separately on immutable f635 source. It excludes both Phase 5g and Phase 5h corrections, has observed assertion and failed-setup/unexecuted cases, and has no complete green result. A final terminal result and individual cause classification are still required; focused passes cannot fill missing later chained stages. Real native Vault testing separately proved the normal Qt named-context mismatch and the normal/private isolation primitives; actual Vault login/export and seeded logout deletion still failed before the pending library correction. Native provider/image/package/platform/mobile gates remain open. No version, release, upstream or frozen-branch/workflow change is included.

| Limitation name | Severity | Solvable or not | Description | Potential solution | Potential bypass and consequences |
| --- | --- | --- | --- | --- | --- |
| External typecheck termination | High | Unresolved in this executor | Normal publication hooks receive external-namespace SIGTERM despite the 4096MiB heap and ordinary-priority retry. | Retain signal/resource evidence and rerun normal gates after suitable capacity/load changes. | Disabling hooks would remove required verification and is not used. |
| Complete pipeline | High | In progress; failures unresolved | Immutable f635 test run is distinct from these passing focused fixtures. | Complete the run, retain final setup/assertion traces and diagnose each failure. | Counting focused or unexecuted cases as a green chain falsifies coverage. |
| Native/platform readiness | Critical | Further implementation and appropriate workers required | Real context/storage tests and provider/package/platform/mobile acceptance remain incomplete. | Complete reviewed real native/library/lifecycle/egress and intended-platform tests before activation. | Fake readiness, policy widening or platform mocks cannot qualify deployment. |
