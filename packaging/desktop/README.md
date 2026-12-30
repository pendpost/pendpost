# Desktop app (macOS, Linux, Windows)

The no-terminal path for non-technical users: download, double-click, and the
dashboard opens.

| System | Files | State |
| --- | --- | --- |
| macOS | `pendpost-macos.dmg` | Live, signed and notarized |
| Linux (x64) | `pendpost-linux-amd64.deb`, `pendpost-linux-x86_64.AppImage` | Attached to every release; needs no certificate |
| Windows (x64) | `pendpost-windows-setup.exe`, `pendpost-windows-x64.appx` | Built and tested on every release, not attached while unsigned (SmartScreen would warn) |

`/download` shows a button per system when its flag is `true` in
`web/src/data/brand.ts` (`DESKTOP_MAC_AVAILABLE`, `DESKTOP_LINUX_AVAILABLE`,
`DESKTOP_WIN_AVAILABLE`). Flip a flag only after a release carries the files, or the
button leads nowhere.

## Approach

The dashboard is already a local web app, so the "app" is a thin shell over
`http://127.0.0.1:8090` plus a bundled runtime: a small Swift app on macOS, and one
Electron app for Linux and Windows.

- **Runtime bundle** (shared by all platforms): the published pendpost file set
  (the same allowlist as npm's `files`: `server.mjs`, `lib/`, `scripts/`, `bin/`,
  `app/dist/`, the clean `data/{plans,media,captions}` example, `rules.json`,
  config templates, the contract docs) plus a **pinned, checksum-verified Node
  runtime** for the target platform. Assembled by
  [`build-bundle.mjs`](build-bundle.mjs). The app writes state to a per-user dir,
  not the read-only bundle: `PENDPOST_ROOT` is
  `~/Library/Application Support/pendpost` (macOS) / `~/.pendpost/workspace` (Linux, Windows).
  On first run [`scripts/desktop-start.mjs`](../../scripts/desktop-start.mjs) seeds
  that dir from the bundled example so a fresh install opens to mock-mode demo data,
  exactly like `npx pendpost`; re-runs never clobber the user's workspace.
- **Bundle hygiene:** the bundle is an allowlist, so it can leak credentials the
  same way the npm tarball nearly did. `build-bundle.mjs` refuses to stage
  `data/clients/**`, raw `.env`, `config.json`, or `sync/`, and
  [`test/desktop-bundle.test.mjs`](../../test/desktop-bundle.test.mjs) stages the
  real output and fails the build on any leak (runs in `npm run check`).
- **macOS:** [`macos/PendpostApp.swift`](macos/PendpostApp.swift) is a WKWebView
  shell that spawns the bundled `node scripts/desktop-start.mjs` directly (no
  launchd, no system node), waits for health, then loads the window. v1 is
  app-lifetime: quitting the app stops the server. Packaged as a signed, notarized,
  **universal** (Intel + Apple Silicon) `.dmg`. The bundled Node needs JIT
  entitlements ([`macos/entitlements.plist`](macos/entitlements.plist)) to run under
  the hardened runtime.
- **Linux and Windows:** [`electron/main.mjs`](electron/main.mjs) does the same with
  Electron. It loads the dashboard only from a server proven to be this user's, stops
  the server it started (never one it merely found), restarts a crashed one at most
  once a minute, and opens every other link in the system browser. The server runs on
  the bundled Node, not on Electron's.
  - The workspace is `~/.pendpost/workspace` on both, not `%APPDATA%`: a Microsoft
    Store app gets a private copy of AppData that a terminal cannot see and that
    normally goes away with the app. The log is `~/.pendpost/desktop.log`.
  - On Ubuntu 24.04 and newer use the `.deb`: it installs the AppArmor profile
    Chromium's sandbox needs there. The AppImage is for other distributions.

Build and try it on Linux (`win` and `dist:win` on Windows):

```bash
node packaging/desktop/build-bundle.mjs --platform linux --out build/desktop-linux
cd packaging/desktop/electron && npm ci && npm run dist:linux
node smoke.mjs out/linux-unpacked/pendpost-desktop
```

[`electron/smoke.mjs`](electron/smoke.mjs) starts a built app in a throwaway home and
checks the server, the dashboard, the workspace and a clean quit.

> The dev-mode launcher at the repo root (`launcher/PendpostApp.swift` + `install.sh`)
> is unchanged - it targets a developer's git clone with a launchd agent. The files
> here are the **bundled-mode** distribution variant.

## CI: `.github/workflows/release-desktop.yml`

Mirrors `release-npm.yml` / `release-image.yml`: runs on a published release or a
manual dispatch, never on a push. The macOS job runs only on `pendpost/pendpost`. The
Linux and Windows jobs also run on a manual dispatch in the private repo, so a branch
can be proven before it is mirrored. Both start the finished app before anything is
attached.

Signing concerns macOS and Windows only. Every step that does not need a certificate
runs unconditionally:

| Trigger | Secrets present? | Result |
| --- | --- | --- |
| `workflow_dispatch` | either | **Unsigned** installers uploaded as **build artifacts** (testable today, before any certs). |
| release published | yes | **Signed + notarized** installers attached to the release. |
| release published | no | Everything assembles, upload is **skipped** (an unsigned asset must never hit a public release), job stays green with a warning. |

Test the whole pipeline now: Actions -> "release desktop" -> Run workflow, then
download the artifacts. They will be unsigned (Gatekeeper/SmartScreen will warn),
which only proves the build; signing is what the secrets below enable.

## Owner secrets (the only thing left to make downloads live)

Add these in the repo's **Settings -> Secrets and variables -> Actions**. Until
they exist the jobs still pass; they just produce unsigned artifacts.

### macOS (Apple Developer Program, ~$99/yr)

| Secret | What it is / how to get it |
| --- | --- |
| `APPLE_DEVELOPER_ID_CERT_P12_BASE64` | Your **Developer ID Application** certificate **with its private key**, exported from Keychain Access as a `.p12`, then base64-encoded: `base64 -i DeveloperID.p12 \| pbcopy`. |
| `APPLE_DEVELOPER_ID_CERT_PASSWORD` | The password you set on that `.p12` export. |
| `APPLE_ID` | Your Apple Developer account email (used by notarytool). |
| `APPLE_TEAM_ID` | Your 10-character Team ID (developer.apple.com -> Membership). |
| `APPLE_APP_PASSWORD` | An **app-specific password** for notarization: appleid.apple.com -> Sign-In and Security -> App-Specific Passwords. Not your account password. |

Get the Developer ID Application certificate from developer.apple.com ->
Certificates -> "+" -> **Developer ID Application** (not "Apple Distribution",
which is App Store only). Export it from Keychain Access including the private key.

### Windows

**Microsoft Store (free, Microsoft signs the package).** Reserve the name in Partner
Center, then copy Product management -> Product identity into two repository
**variables** (they are public values, not secrets):

| Variable | Partner Center field |
| --- | --- |
| `PENDPOST_APPX_IDENTITY_NAME` | Package/Identity/Name |
| `PENDPOST_APPX_PUBLISHER` | Package/Identity/Publisher (`CN=...`) |

The next run then builds `pendpost-windows-x64.appx` as a build artifact to submit.

**Direct download (paid certificate).** Add `WINDOWS_CERT_PFX_BASE64` (the
base64-encoded `.pfx` with its private key) and `WINDOWS_CERT_PASSWORD` as secrets;
the installer is then signed and attached to releases. A certificate that cannot be
exported to a `.pfx` needs a cloud signing service and a change to the build step.

## Going live (owner)

1. Publish a release. The macOS and Linux files are attached automatically.
2. Verify on a clean machine: `spctl -a -vv /Applications/pendpost.app` says
   "accepted, source=Notarized Developer ID"; the `.deb` installs and opens on Ubuntu.
3. Flip that system's flag in `web/src/data/brand.ts` and deploy the site.

## When a release ships without a desktop file

The `verify-assets` job in `release-desktop.yml` turns the run red whenever a
release lacks the `.dmg` or a Linux package; its summary names the cause and the fix. Until
it is fixed, pendpost.com/download keeps working: its macOS and Linux buttons go through
a small redirect that picks the newest release that still has the file.

A plain "Re-run jobs" does NOT help when the workflow itself was the problem: a
re-run reuses the workflow file at the release's commit. Instead, once the fix is
on the public repo's `main`, attach the files to the existing release with:

```bash
gh workflow run release-desktop.yml --repo pendpost/pendpost --ref main -f release_tag=vX.Y.Z
```

That builds the tagged code with the current workflow, signs, notarizes and
uploads the desktop files to `vX.Y.Z` (it never touches other assets).

Past incident: GitHub retired the `macos-14` runner images on 2026-11-02, so the
macos job of v2.12.0 and v2.12.1 was refused before its first step ("The
configuration 'macos-14-arm64-us-default' is not supported") and both releases
went out without a `.dmg`. The job now runs on `macos-latest`.

## Known caveat (be honest on /download)

GUI install removes the *install* barrier, not the *connect-a-platform* barrier:
real platform OAuth still runs a short per-engine CLI ceremony. Mock mode is fully
GUI (the "try it now" path). In-app OAuth buttons, auto-update, start on
login, a tray icon, and an optional always-on LaunchAgent on macOS are sensible
follow-ons, not v1.
