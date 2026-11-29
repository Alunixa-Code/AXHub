# AXHub packaging contract

AXHub keeps the official Codex installation untouched and packages a copied Electron runtime.

## Windows build

Install the build dependencies (Node 24, Git, Rust 1.95/MSVC, and Go 1.26.10; the end user does not need those tools). Local Windows development can use the pinned cached desktop runtime:

```powershell
npm ci
npm test
npm run build:native
npm run prepare:upstream
npm run patch
npm run package -- --stage-only
node scripts/package-windows-stage.mjs
node scripts/package-windows-portable.mjs --installer-zip
```

Set `AXHUB_UPSTREAM_APP` at **build time** to use another copy of the same pinned `app` directory. The package stage contains the rebuilt `resources/bin/codex.exe`, `resources/bin/CLIProxyAPI.exe`, and the Windows credential helper. CI rebuilds the Windows backend with source-path remapping, then tests that exact stage before creating NSIS, portable EXE and ZIP packages under `.artifacts/releases/`.

## macOS and Linux

Only build on the target OS and architecture. The release workflow restores the checksum-pinned desktop baseline with `restore-desktop-baseline.mjs`; it never discovers a Windows installation on a Unix host. `prepare-unix-runtime.mjs` downloads the pinned official Owl shell, verifies the macOS vendor signature or Linux package digest, rebuilds Electron native addons for the target ABI, and removes Windows binaries. `build-native.mjs` compiles the pinned Rust and Go sources on that runner. Reused backend artifacts must match the source fingerprint, architecture and recorded digests.

The pinned Owl shell exposes Node ABI 143 but also custom V8 symbols. SQLite therefore uses the target-native module and matching JavaScript shipped in that checksum-verified vendor shell, rather than pretending a stock Electron rebuild is ABI-compatible. The stock-header SQLite rebuild is not distributed. Node-pty, HID, serialport and the macOS Objective-C bridge are rebuilt on their native runners; actual SQLite queries and PTY execution are mandatory startup gates. Rebuilding SQLite itself from source requires the corresponding Owl SDK/headers, not stock Electron headers.

The macOS stage assigns `org.axhub.desktop`, signs ad hoc by default, and targets DMG/ZIP. Set `AXHUB_MAC_SIGN_IDENTITY` for local signing with an existing certificate. Linux targets AppImage/deb. Both pipelines require target-native verification; Windows checks are not evidence that either build works on a different OS.

## Unified public release

Push a new `v<package.json version>` tag to start `.github/workflows/release.yml`. Standard Windows, macOS arm64 and Linux x64 runners execute concurrently. The manual dispatch can rehearse all three platforms or retry one platform; manual rehearsals do not publish a partial stable release.

Each job runs Rust and Node tests, verifies executable permissions and architecture, and launches the actual staged desktop with a newly created empty HOME and isolated userData. Startup checks include the zero-model setup catalog, local credential fallback, embedded gateway, native SQLite, a real PTY process and the native composer/bridge. Linux uses Xvfb. No paid signing identity or system keyring is required.

The macOS job also verifies `codesign --verify --deep --strict` before and after packaging, mounts the final DMG read-only and checks its identity and exact resources. Linux checks AppImage/DEB payload hashes and starts the extracted AppImage. Public source and staged-payload scanning reject private files, credentials and personal paths without printing their values.

Only after all three native jobs succeed does the publish job verify each artifact's SHA256, source revision, platform and version, then publish a single complete GitHub Release with `SHA256SUMS.txt`. Intermediate Actions artifacts expire after one day. Normal release gates do not run the optional large-Diff performance suite or install/uninstall a package on the developer's computer.

## Optional deep development verifiers

The separate `verify`, `verify:packaged`, `verify:proxy-management` and `verify:performance` commands below retain their older, stricter opt-in development contracts; they are not invoked by the native release workflow described above. Run them only when that expanded scope is explicitly wanted.

The verifier hashes the binaries and ASAR, checks that only the ASAR integrity fuse changed, exercises the bundled `app-server` against four loopback HTTP fixtures, verifies edits with all three kernels and restores the persisted conversation. It then launches the actual staged Electron executable with a temporary profile, checks the settings UI and localization, records GPU feature status, starts the bundled gateway, and verifies process cleanup. This does not exercise real provider credentials, hosted account entitlements, or compatibility with older official session schema versions.

The real `app-server` loopback-fixture suite also invokes Claude-compatible `LS`, `NotebookRead`, and `NotebookEdit` through native Anthropic tool calls; it confirms workspace listing, notebook source without stored outputs, cell mutation/output invalidation, and persisted file contents. Separate Rust tests cover notebook path confinement, invalid formats, ambiguous IDs, and atomic failure behavior.

On Windows, `verify:packaged` additionally hashes the generated installer and portable executables, starts the portable app, performs an actual temporary NSIS installation, compares installed payload hashes, launches the installed app, and runs its uninstaller. It rejects an existing AXHub installation outside the verification workspace instead of overwriting it. Registry entries and shortcuts created by the verification installation are removed by NSIS.

`verify:performance` launches an isolated actual Electron workspace and sends genuine Git diff payloads through the pinned native `/diff` route. It verifies 24,000 changed lines in one file and 40,000 changed lines across 20 files, content and last-line reachability, native mouse-wheel input, line selection and unified-layout switching. The 4-second full-range scroll stress test requires p95 frame intervals <=34ms, maximum <=150ms, and peak rendered line DOM <=2,000. The installer gate rejects stale or baseline-only performance evidence, a mismatched ASAR/backend/version, incomplete file coverage and failed interaction checks.

The embedded CLIProxyAPI exposes an authenticated V8 management API only on `127.0.0.1`. Its management password is generated into the OS credential vault and passed only to the gateway child process. `verify:proxy-management` exercises the real packaged gateway binary with a disposable isolated home, checks unauthenticated/invalid requests, lists an empty account pool, begins and cancels Codex, Claude and Antigravity OAuth intents, verifies the actual owned gateway and callback listeners bind exclusively to `127.0.0.1`, and confirms cancellation closes them. The test never opens a browser or exchanges a real user credential. OAuth callbacks use a deterministic Go build overlay against the pinned upstream commit; the overlay is discarded after compilation and the upstream checkout stays pristine. The real desktop smoke opens the localized account-pool page with the gateway running and adds its Responses endpoint to the model-provider catalogue, checking that the system credential store holds its API key and the dynamic loopback port populates the Base URL.

Use `npm run verify:performance -- --profile` only for opt-in local CPU profiling; the native Electron debugger attaches solely during that isolated benchmark and writes disposable `.cpuprofile` files. Normal application startup does not attach a debugger. For frontend-only iteration, `npm run package -- --stage-only --refresh-stage` validates and atomically refreshes the current managed stage, without recopying or changing its native binaries. Create a new stage after changing binaries.
