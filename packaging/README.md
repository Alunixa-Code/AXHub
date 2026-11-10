# AXHub packaging contract

AXHub keeps the official Codex installation untouched and packages a copied Electron runtime.

## Windows build

Use a checked-out copy of the installed `app` directory:

```powershell
$env:AXHUB_UPSTREAM_APP = 'C:\path\to\Codex\app'
npm test
node scripts/prepare-upstream.mjs
node scripts/patch-desktop.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-backend.ps1
node scripts/package.mjs
node scripts/verify.mjs
```

The package stage contains `resources/bin/codex.exe` and `resources/bin/CLIProxyAPI.exe`, and the build emits the NSIS and portable Windows artifacts under `.artifacts/releases/`.

## macOS and Linux

The same ASAR patch queue, Rust native crate, protocol fixtures, and Electron Builder targets are shared across platforms.

Build platform-native binaries on the target host, place them in `.build/bin/` (`codex` and `CLIProxyAPI`), prepare the platform's upstream Electron application into `.build/upstream/`, then run the same `package.mjs` entry point with a platform-specific staging adapter.

`packaging/electron-builder.yml` declares DMG/ZIP targets for macOS and AppImage/deb/RPM targets for Linux. Signing and notarization remain host-owned inputs and are never automated with credentials in this repository.

## Verification boundaries

The local verifier proves archive contents, fuse-patched Electron startup, AXHub control-channel authentication, GPU status collection, and the presence of all four protocol and three kernel registrations. Provider credentials and live upstream calls are intentionally not part of CI.
