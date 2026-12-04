# Android pairing and viewer URL core — 4 December 2026

This records local implemented/tested changes awaiting their separate code publication at this checkpoint.

The Android core now compiles and its complete JVM suite passed **875/875 cases across79 classes,zero failures/errors/skips,Gradle exit0**. This corrects the actual token-result type error, storage/registry safety issues, route-bound replacement credentials and strict Companion viewer URL decoding. It does not implement authenticated CustomTabs/noVNC viewing or qualify an Android app/device/package. Application IDs, version and release workflow remain unchanged.

## Corrected behavior

TokenStore.ReadResult is handled exhaustively: Found returns a private route-bound replacement capability; Missing means genuinely absent; locked/unavailable/thrown reads fail safely before redemption or QR burn. Cancellation is rechecked after potentially non-cooperative reads. Storage errors disclose a safe message without private diagnostics. Server-code pairing does not read or forward a desktop replacement bearer.

A failed registry load is unknown, not empty. Pairing retries the read under the existing mutex and refuses before network/token/registry writes if it still cannot load. Successful empty registry is distinct; a known registry with a locked selected token can still add a different computer safely. Recovery with the same QR/request retains existing computers and tokens.

The nonserializable PairingReplacement privately captures an immutable set of the saved connection's authorized canonical scheme/host/effective-port routes and the token. Its string representation is redacted. Every direct/retried pairing request checks the actual allowed endpoint before including a replacement token. Desktop pairing and health clients refuse redirects; no new origin can receive a saved token merely by overlapping one route in an invitation. Saved identity reuse also matches only the actual canonical winning route; an unrelated supplied-ID collision gets a fresh UUID instead of overwriting another computer/token.

Companion's exact relative /vps-viewer/session/vnc.html join path is resolved against the already configured HTTPS endpoint before the unchanged strict wire serializer. Arbitrary relative paths, authorities, traversal, triple-leading slashes, backslashes, invalid ports/userinfo and malformed session paths are refused. Original raw prefix validation precedes Java URI normalization. Valid absolute HTTPS joins retain their existing behavior. No bearer is placed in a browser URL or fragment, and Companion's Origin-before-token refusal remains unchanged.

A protected winning route remains HOSTED-only on subsequent use/restore; it does not regain cleartext Tailnet fallback. Two old fixtures asserted the superseded route policy; their corrections strengthen current security, retaining replay IDs, single-token, no-local-secret and restored live-session assertions. No timeout increase or skip was used. The public route-consent doc now agrees with the unchanged runtime rule.

## Actual tests and independent review

| Execution | Actual result | Follow-up |
| --- | --- | --- |
| First compilation attempts |Exit1,zero executed cases | Actual ReadResult/String mismatch and stale four-argument/positional client fixtures corrected; failed logs preserved |
| Initial complete core |870cases,867passed/3failed,zero skips | Two stale route fixtures and one genuine triple-slash parser defect individually diagnosed |
| Actual TLS correction attempt |235cases,234passed/onefailed,zero skips | A queued-response fixture did not handle legitimate re-probing; path-dispatched server retained all bearer/body assertions |
| Final focused execution |236/236passed,zero skips,exit0 | Real TLS request bodies, route retries/redirects/canonical default ports and final saved records exercised |
| Complete corrected core |875/875passed,79classes,zero skips,exit0 | Exact changed-source hashes unchanged through the run; independent reviewer rehashed and recounted every XML case |
| Companion viewer relay |17/17passed,exit0 | Existing authenticated native relay contract only; Android app viewer remains separate |

Actual HTTPS loopback servers prove savedA's token is absent when unknownB wins first or follows trustedA's502 retry, normal/direct trusted replacement works, redirect bodies are not replayed and authority case/default443 normalize consistently. A real Session+TLS two-computer test proves an A+B invitation won by B preserves A's entire saved record/token and stores B under a distinct identity/token. Captured route lists cannot be changed after capability creation. Storage locked/corrupt/throw/recovery, genuine missing, cancellation, unknown registry and server identity-change cases assert no unauthorized redemption/persistence and correct same-request recovery.

Independent iterative review initially required changes for bearer leakage, overlapping-route identity overwrite and triple-slash URL admission. The owner corrected all three; final independent review is CLEAR for the exact complete-core source/test hashes. Root separately inspected actual callers and found one additional app OnboardingScene test seam still using four arguments; it now accepts the correct fifth replacement-capability argument without changing its behavior/assertions. This app test was **not compiled or executed** by the875-case core command. A separate actual :app:testDebugUnitTest attempt on4December15:07:36–15:07:52 exited1 because the SDK location was missing (neither ANDROID_HOME nor sdk.dir); zero app cases executed. The complete app test source remains for execution after official SDK37 setup. No missing production behavior was restored to satisfy stale fixtures.

Source/patch/XML/log/exit evidence: private recovery-20261204-android-pairing/result.json, full-core-2-results and REVIEW-NOTES.md; independent exact-hash and XML recount in recovery-20261204-android-independent/review-final.json. The same-directory older failing executions remain retained. Raw fixture servers/accounts/tokens were synthetic and private; no user's live connection/account/profile was used.

## Reproduction and open acceptance

The exact executed command used pinned Gradle9.5/JDK17, GRADLE_USER_HOME=/tmp/openbot-viewer-mobile-20261204/gradle, android/gradlew --no-daemon -p android --project-cache-dir /tmp/openbot-android-pairing-20261204/project-cache --init-script /tmp/openbot-android-pairing-20261204/build-output.gradle :core:test --max-workers=1. The init script relocated build outputs only; there were no case filters, retry/skip overrides, assertions disabled or SDK substitution. A fresh executor must restore the wrapper/toolchain and recreate its own private paths.

The repository app targets SDK37. An actual app build, Robolectric/app tests, emulator/device keyguard/lifecycle/CustomTabs rendering, authenticated noVNC assets/binary WebSocket/reconnect/revocation and full native browser viewing remain open. Native v1 SSE and noVNC are distinct. CustomTabs cannot supply the paired bearer and browser WebSockets send Origin; URL normalization alone cannot make that viewer authenticate. A separately reviewed narrow private native loopback relay/owned-viewer handle must preserve the paired token and existing Origin/ownership rules. No token-query/JavaScript/global Origin bypass is acceptable.

| Limitation name | Severity | Solvable? | Description | Potential solution | Potential bypass and consequences |
| --- | --- | --- | --- | --- | --- |
| App SDK/device qualification | High for app acceptance | Tool setup solvable; device capability unqualified | Core JDK17 works, app SDK37/runtime/device not qualified; app seam fix unexecuted | Restore official SDK37/build tools and run app tests/build plus suitable device/emulator acceptance | Lowering SDK, faking tool results or treating core green as device proof hides compatibility failures; not used |
| Authenticated mobile noVNC | High | Implementation pending | CustomTabs lacks native bearer; browser WS includes Origin | Complete private capability-scoped native relay and real app/server/device tests | Weakening Origin or exposing paired bearer leaks authority; not used |
| Production dual-browser/release | High | Remaining implementation/qualification | Concrete provider, native packages and completed full branch chain still missing | Finish provider/authority/bridge, installed images/packages and actual target gates | Unit/core success is insufficient for release; no version/release change |
