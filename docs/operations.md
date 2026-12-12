# Operations Guide — ServePro Print Agent

**Version:** 1.0 (2026-10-22) · Audience: SaaS support engineers, restaurant IT,
release engineers.

## 1. Installation (per restaurant)

1. Download installer (`ServeProPrintAgent-Setup-x.y.z.exe`) from the SaaS download page
   (unsigned — verify the SHA-256 checksum from the GitHub Release before run).
   **SmartScreen note:** Windows shows "Windows protected your PC / Unknown
   publisher" on first run. This is expected for our unsigned installer
   (ADR-14): choose **More info → Run anyway**. It appears on every install
   until code signing is adopted.
2. Run installer (per-user install, no admin required unless the spooler transport is
   used — driver installation is a separate vendor step).
3. Launch → tray icon → pairing wizard → enter pairing code from web app
   (`Settings → Printing → Add agent`, code TTL 10 min, single use).
4. Add printers in the web app (transport kind, IP/port or Windows printer name,
   station), then run **Test print** per printer from the agent tray UI.
5. Health is visible in web app `Settings → Printing → Agents` (heartbeat ≤ 30 s old —
   the agent sends one every 10 s, so three missed beats read as offline).

Site network prerequisites: outbound TCP 443 (wss+https) to `*.saas-host`; outbound TCP
9100 to printer IPs on the local LAN; no inbound rules; NTP-synchronized clock
(expiry checks depend on it; RTC skew > 5 min raises a diagnostic warning).

## 2. Daily operation

- Agent autostarts at login (documented registry `Run` key), single-instance lock.
- Job statuses appear in the web app per the normative wording table
  (`api-contract.md` §3.1). Support scripts must never tell customers "printed" —
  the strongest supported claim is "sent to printer / handed off".
- `ambiguous` jobs surface in the agent tray UI ("Verify printer — outcome of last
  ticket unknown") and in the web app; resolution per printer `duplicate_policy`
  (`ask_operator` default).

## 3. Updates

There is **no auto-updater** (ADR-14). New versions ship as
`ServeProPrintAgent-Setup-x.y.z.exe` on the SaaS download page (built by the Release
workflow from a `vX.Y.Z` tag); updating means running the new installer.

The product name is **ServePro Print Agent**, so the packaged exe, the install
folder and the Electron userData folder use that name
(`%APPDATA%\ServePro Print Agent`). An install upgraded from a build whose
product name was `Print Agent` starts with an empty userData folder and must be
re-paired — export nothing, just pair again.

Consequences of the unsigned manual model, accepted by ADR-14:

- SmartScreen warns "unknown publisher" on every install (§1) — expected.
- Downgrades are not refused: installing an older installer file simply reverts
  the version.
- There is no kill switch or staged rollout. A broken release is pulled from the
  download page and restaurants reinstall the previous installer.
- Electron major upgrades are still tested against the contract test suite
  before entering a release (§6).

## 4. Diagnostics & support runbooks

### 4.1 Diagnostics surface (local UI)

Tray menu: agent status, connection state, queue depth, per-printer last outcome,
"Export diagnostics bundle" (zip: redacted logs, config snapshot without secrets,
recent 50 job outcomes, OS/print-driver inventory). Upload is user-confirmed.

### 4.2 Runbook: printer not printing

1. Web app: job status? `failed` → error code; `sent_to_printer` stuck → §4.3;
   `ambiguous` → resolve prompt.
2. Agent tray → printer health; run Test print.
3. TCP transport: `Test-NetConnection <printer-ip> -Port 9100` from the cashier PC.
4. Spooler transport: Windows queue paused? driver datatype RAW? (printer-compat §6).
5. Paper/cover LEDs; power-cycle printer (expect possible `ambiguous` on in-flight job).
6. Collect diagnostics bundle → attach to ticket.

### 4.3 Runbook: jobs stuck in "sent_to_printer" / duplicated

- Known physical ambiguity (PRD G8): a stuck `sent_to_printer` with a healthy printer
  usually means paper-out mid-stream — check printer, use manual reprint.
- Duplicates: capture job `idempotency_key` + `attempt` values from the web app job
  log; check printer-driver spool-reprint setting (T4 residual); file issue with
  diagnostics bundle.

### 4.4 Runbook: compromised/lost device

1. Web app → Agents → **Revoke** (immediate server-side enforcement).
2. If device returns: fresh install + re-pair; local wipe happens on next connect of
   the old install (or uninstall manually).
3. Rotate nothing on the SaaS side beyond the agent identity (tenants are unaffected).

### 4.5 Runbook: restaurant network blocks WSS

- Fallback REST polling engages automatically (60 s interval, degraded latency).
- Ask site IT to allow outbound 443 to the SaaS host; proxy with TLS interception is
  unsupported for WSS (cert pinning) — REST polling still works.

### 4.6 Runbook: pairing, unpair & local wipe

Pairing (fresh install or re-pair after revocation):

1. Web app dashboard: `Settings → Printers → Add agent` generates an 8-character
   code. Codes are **single-use** and expire after **10 minutes** — generate a fresh
   one per attempt.
2. Agent UI → **Setup** screen → enter the code. The agent exchanges it for device
   credentials (stored DPAPI-protected); the pairing date shows in Settings.
3. If pairing fails with `code_invalid`/`code_expired`, do not retry the same code —
   issue a new one.

Unpair / revocation — the agent wipes, locally:

| Wiped                     | Notes                                                     |
| ------------------------- | --------------------------------------------------------- |
| Device credentials/tokens | The DPAPI-protected identity store                        |
| Job history               | The entire local `jobs` table                             |
| Printer configurations    | The local printers store                                  |
| Cached server config      | The `cloud_config` cache                                  |
| Pairing date              | `pairedAt` (Settings shows the agent as unpaired)         |

The wipe is best-effort: a failed step is logged, and the agent still reports the
revoked state honestly ("local data wipe was triggered"). If a wiped device must be
fully sanitized (lost-device case, §4.4), uninstall + delete `%APPDATA%/print-agent`
as the belt-and-braces step.

### 4.7 Logs & diagnostics data sources

- Log files: `electron-log` under `%APPDATA%/print-agent/logs/`, 5 MiB rotation
  (older file kept as `.old`). Every line is redacted before it reaches any
  transport — no PII or credentials (CLAUDE.md 6/7).
- Diagnostics screen, and where each number comes from:
  - **Report** (version, Electron version, platform, uptime, DB size, journal
    mode, queue depth): live process + local-store introspection.
  - **Connectivity checks**: cloud API reachability (5 s timeout), per-printer
    test connection, SQLite `quick_check`.
  - **Recent logs**: the in-memory ring buffer (last 500 redacted lines) — this
    is what support sees without pulling the full file bundle; the exported
    bundle adds the on-disk log files and the recent-50 job outcomes.

## 5. Monitoring (SaaS side)

| Signal                                                 | Alert                               |
| ------------------------------------------------------ | ----------------------------------- |
| Agent heartbeat absent ≥ 30 s                          | Warn (per agent)                    |
| `failed` ack rate > 5% / 15 min per restaurant         | Page                                |
| `ambiguous` rate > 2%                                  | Page (indicates crashes/power loss) |
| Queue age (issued → accepted) > 60 s with agent online | Warn                                |
| Token-refresh conflicts (possible theft, T1)           | Immediate revoke + notify           |

## 6. Build & release checklist

1. CI green on `main` (gate + smoke — §9).
2. `pnpm release patch|minor|major` from a clean, up-to-date `main` — bumps the
   version, tags, and pushes; the Release workflow builds, packages, smokes the
   packaged exe, and publishes the GitHub Release with
   `ServeProPrintAgent-Setup-x.y.z.exe` + `.sha256`.
3. Download the installer and verify the SHA-256 checksum against the Release.
4. **Confirm the install runbook has the Settings → Server step** — the agent
   ships with no API URL; the operator enters the Laravel production URL (with
   `/api/agent/v1`) on first launch (§8).
5. **Confirm the pairing-code alphabet** `^[A-Z0-9]{8}$` with the Laravel team
   (the agent pins this regex).
6. Upload the installer to the SaaS download page. SmartScreen warnings at
   restaurants are expected (§1, ADR-14).
7. Before any Electron major bump enters a release: upgrade smoke on
   Win10 19045 and Win11 23H2, clean profile + upgrade path.
8. Spooler RAW capture (release trains that change `native/spooler-raw/` or the
   transport layer): on a Windows machine, run
   `powershell -ExecutionPolicy Bypass -File scripts/setup-capture-printer.ps1`
   elevated, then `pnpm vitest run tests/spooler-raw-capture.test.ts` — the
   byte-exact capture test must PASS (it auto-skips without the printer).
   Teardown: `Remove-Printer PrintAgentCapture`. Real-hardware pass/fail stays
   tracked as R-VAL-4 (printer-compatibility §6).

If the version-bump commit + tag landed locally but `git push` failed, do not
re-run `pnpm release` (it would skip a version): push manually with
`git push origin main vX.Y.Z`, or undo locally (`git tag -d vX.Y.Z` +
`git reset --hard HEAD~1`) and retry.

### Release-train smoke records

> **Item 4 was retired on 2026-12-08:** it used to read "confirm the production
> API URL is compiled in". The agent now ships with no API URL — the operator
> enters it on Settings → Server (§8; tested before saving, Reset un-pairs the
> device) — so the "item 4" blockers recorded in the 2026-10-30 and 11-02
> trains below are historical only.

- **2026-11-02 (0.1.1 → 0.1.2 smoke train on Win10 19045, packaged functional
  pass vs the local Laravel backend):**
  - NSIS packages built clean (`PrintAgent-Setup-0.1.1.exe`, then 0.1.2 via a
    temporary uncommitted version bump for the upgrade leg — unsigned, ADR-14).
  - No-listen smoke: **PASS** on both `win-unpacked` and the installed exe
    (4 processes, zero LISTEN sockets, AC-4).
  - Install smoke (Win10 19045): **PASS** — assisted per-user wizard
    (`perMachine: false`), installs to
    `%LOCALAPPDATA%\Programs\ServePro Print Agent`.
  - Upgrade smoke: **PASS** — 0.1.2 installs over 0.1.1; `%APPDATA%\ServePro
    Print Agent` userData (settings, printers, identity kv, job db) preserved.
  - Packaged functional pass vs `http://localhost:8000` (pairing → online →
    cloud config apply → POS order job → render → tcp_raw print → ack chain →
    server `completed`, attempts 1, ESC/POS captured byte-exact): **PASS**
    using the `PRINT_AGENT_API_URL` + `PRINT_AGENT_ALLOW_HTTP=1` env override
    (now honored on packaged builds for exactly this checklist step).
  - Revoke wipe on the packaged build: **PASS** (dashboard revoke → local
    identity/printers/jobs wiped, revoked screen).
  - Spooler RAW functional leg: **PASS** — `PrintAgentCapture` created on a
    Standard TCP/IP port (`CAPTURE_9100` → a loopback-adjacent listener on
    `192.168.0.160:9100`); a POS order job through the packaged app delivered
    **424 byte-exact ESC/POS bytes** (RAW datatype passthrough, starts
    `ESC @`) and the server job reached `completed` (attempts 1). This is the
    byte-exact spooler capture evidence for the transport (R-VAL-4's capture
    half; real-hardware pass/fail stays with B1). Note: the file-port
    registry trick in `setup-capture-printer.ps1` did not enumerate on this
    box — the script now stages the `Generic / Text Only` driver
    (`prnge001.inf` is not pre-staged on stock 19045) and supports a
    `-CaptureHost` TCP-capture mode, which is what this run used.
  - Open on this train: item 4 (production API URL placeholder — blocks the
    tagged release) and the Win11 23H2 install/upgrade leg.
  - Dev-app functional pass vs the same backend was recorded 2026-10-31 (see
    the local-backend E2E notes); this train repeated it on the installed
    binary.

- **2026-10-30 (pre-0.1.2 smoke of current main, post-A1/A2/polling):**
  - CI green on `main` (run 41011166433). Note: runners are pinned to
    `windows-2022` — `windows-latest` moved to a VS2026 image that the
    node-gyp bundled with pnpm cannot detect, breaking the
    `print-agent-spooler-raw` install script (fixed in 764cc74).
  - Local NSIS package of current main built clean
    (`dist-release/PrintAgent-Setup-0.1.1.exe`, unsigned per ADR-14).
  - No-listen smoke on the packaged exe: **PASS** (4 processes, zero LISTEN
    sockets, AC-4).
  - Open on this train: item 4 (production API URL still the placeholder —
    blocks cutting the tagged release), item 8 (spooler RAW capture run —
    needs an elevated shell), the NSIS install/upgrade smoke on Win10 19045 +
    Win11 23H2, and the functional pairing → poll → test print → revoke
    pass (blocked on a staging backend).

## 7. Support data retention

- Agent local logs: 14 days rolling, PII-redacted (threat T7).
- Diagnostics bundles: stored in SaaS support ticket scope, 90 days.
- Job outcome history: server-side per tenant retention policy (SaaS concern).

## 8. Configuration & environment

Settings live in `%APPDATA%/ServePro Print Agent/settings.json`, edited via the agent
Settings screen:

- **Start minimized to tray** (default: on). Honored in packaged builds only —
  dev mode (`electron-vite dev`) always shows the window.
- **Log level** (`debug|info|warn|error`, default `info`): applied to the file
  transport immediately, no restart needed. `debug` is noticeably chattier; use
  it only while reproducing a ticket.
- **Server address**: the cloud API base URL, entered once on the Settings →
  Server page — **it is not read from the environment and no URL is compiled
  into the build**. It must include the `/api/agent/v1` path prefix (the
  transport appends `/pair`, `/jobs`, … directly) and use `https://`. After the
  first save the field is read-only; **Reset** clears it and un-pairs the device
  (credentials belong to that server), after which the address can be entered
  again. **Test connection** probes the address (typed or saved) with a single
  unauthenticated `GET /jobs` — a `401` proves DNS, TLS and the versioned path;
  nothing is stored and no device credential is sent. Wording for the outcomes
  (`401` reachable, `404` wrong path, DNS/TLS/firewall failures) is produced in
  main (`cloud-client/probe.ts`) and displayed verbatim. A rejected address is
  explained in one operator sentence naming the actual problem (missing
  `https://`, embedded credentials, query/fragment, incomplete URL); the IPC
  machine code and Electron's "Error invoking remote method" wrapper are
  stripped before display.
- **Launch at login**: also available from the tray menu.

Environment overrides (local/testing only — never set these on restaurant PCs):

- `PRINT_AGENT_ALLOW_HTTP=1` permits a plain-`http` server address (local
  backend or TLS-terminating proxy), i.e. it widens what the Settings → Server
  page accepts. Works on packaged builds too, so an installed build can be
  smoke-tested against a local backend. It must come from a controlled
  launcher, never from the machine's global environment.
- `ELECTRON_RENDERER_URL` is set by `electron-vite dev` itself (renderer dev
  server); it also forces the window visible and widens the IPC sender guard to
  accept the dev-server origin.

## 9. CI

Two GitHub Actions workflows (`.github/workflows/`), both on Windows runners:

- **CI** — every PR and every push to `main`: dependency-admission gate
  (`check-deps.mjs`: license allowlist MIT/Apache-2.0/BSD/ISC, exact pins,
  build-script allowlist — CLAUDE.md rule 10), CycloneDX SBOM (uploaded as a
  workflow artifact per run), lint, typecheck, full test suite (renderer fuzz
  corpus included), then build + dev fuses + the `no-listen` smoke
  (zero LISTEN sockets, AC-4).
- **Release** — a pushed `vX.Y.Z` tag: full gate again, electron-builder NSIS
  package with production fuses, `no-listen` smoke against the packaged exe,
  SHA-256 checksum, GitHub Release with installer + checksum (§6).

Artifacts: installers live on GitHub Releases; every CI run keeps a CycloneDX
SBOM artifact (90-day default retention).

