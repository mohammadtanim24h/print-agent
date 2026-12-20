# ServePro Print Agent

Windows x64 Electron agent for a restaurant SaaS. It receives print jobs from the
Laravel backend over **outbound-only** connections, renders them to **ESC/POS**, and
sends them to 80 mm thermal printers.

Current version: **0.1.6**. Core pipeline is implemented end to end: pairing, cloud
delivery (WSS push + REST polling fallback), job engine with crash recovery, receipt
and kitchen rendering, TCP `:9100` and Windows spooler RAW transports, tray UI, and
NSIS packaging. Physical-hardware validation (P9) is still open.

## How it works

```
Laravel SaaS ──(wss / https, outbound only)──▶ MAIN PROCESS
                                               ├─ cloud-client      pairing, jobs, acks, heartbeat
                                               ├─ job-engine        SQLite queue + state machine
                                               ├─ renderer          doc JSON ──▶ ESC/POS bytes
                                               └─ transports        tcp-raw :9100 / spooler RAW
                                                        │
                                                        ▼
                                                 80 mm ESC/POS printer
```

- The agent **never listens** on a port. No HTTP server, no debug port. Everything is
  an outbound connection.
- Jobs arrive as structured JSON (`doc_version: 1`), are validated with strict zod
  schemas, stored in SQLite before printing, then rendered locally.
- The UI (React) runs sandboxed (`contextIsolation`, no Node) and talks to the main
  process only through validated IPC.
- `completed` means **handed off to the printer/driver**, not "physically printed".
  There is no `printed` state, by design. Ambiguous outcomes go to `ambiguous` and
  need an operator (or the configured duplicate policy).

## Requirements

- Windows 10/11 x64 (only supported target)
- Node.js 24+
- pnpm 10 (`packageManager` pins 10.33.0)
- Microsoft C++ Build Tools + Python for the native spooler addon (`node-gyp`).
  This is only needed to `pnpm install` from source.

## Install

```bash
pnpm install
```

## Development

### 1. Start the ESC/POS emulators (counter + kitchen)

The agent's `tcp_raw` transport connects to any TCP socket on `:9100`. Start the
[`escpos-emulator`](https://www.npmjs.com/package/escpos-emulator) with the counter and
kitchen printers:

```bash
pnpm emulators
```

This runs `npx escpos-emulator@0.3.0` (fetched on first run, not a project dependency)
with two virtual printers and prints the LAN IP to use in the dashboard.

- **Counter** printer: TCP `9100`
- **Kitchen** printer: TCP `9101`
- **Live receipt preview / REST API**: http://localhost:3001

To start the emulators **and** the agent (step 2) in one terminal, run
`pnpm dev:all` instead. Ctrl+C stops both.

The emulator is a separate process, so the agent's "no listening sockets" rule is
unaffected. Windows Firewall may ask to allow Node on private networks — allow it.

### 2. Start the agent

```bash
pnpm dev
```

This starts the Vite dev server and Electron. To point it at a local Laravel backend
over plain HTTP:

```bash
pnpm dev:local
```

That is `pnpm dev` with `PRINT_AGENT_ALLOW_HTTP=1` set. Start the backend on the same
port (`php artisan serve --port=8090`), then open the agent's **Settings → Server**
page and enter `http://localhost:8090/api/agent/v1` (the base URL always includes the
`/api/agent/v1` path prefix).

### 3. Pair and add the printers

1. In the dashboard: **Settings → Printing → Add agent**, copy the 8-character code
   (single use, expires in 10 minutes).
2. In the agent: **Setup** → enter the code.
3. In the dashboard: **Settings → Printers** → add the counter and kitchen printers:
   - Transport: `tcp_raw`
   - Host: your **LAN IPv4** (run `ipconfig`, e.g. `192.168.1.42`)
   - Port: `9100` for counter, `9101` for kitchen
   - Role: `receipt` / `kitchen` as appropriate

> The agent only allows IP-literal printer hosts and **blocks loopback**. Do not use
> `127.0.0.1` — use the machine's LAN IP. The emulator listens on all interfaces.

4. Use **Test print** in the agent, or place an order in the dashboard, and watch the
   receipt appear at http://localhost:3001.

Notes: the emulator does not render QR codes or raster images, and it never answers
printer status probes — keep `statusPolling: false` on test printers.

The full manual and automated E2E walkthrough is in
[`docs/testing-with-virtual-printer.md`](docs/testing-with-virtual-printer.md).

## Commands

| Command               | What it does                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `pnpm dev`            | Dev run (Vite dev server + Electron)                                                              |
| `pnpm dev:local`      | Dev run that allows a plain-`http://` local backend (enter its URL in Settings)                   |
| `pnpm dev:all`        | Emulators + local dev agent together, stopped together                                            |
| `pnpm emulators`      | Counter `:9100` + kitchen `:9101` ESC/POS emulators, preview on `:3001`                           |
| `pnpm build`          | Build main / preload / renderer into `out/`                                                       |
| `pnpm start`          | Preview the built app (`electron-vite preview`)                                                   |
| `pnpm test`           | Vitest unit + UI tests (hermetic, includes the renderer fuzz suite)                               |
| `pnpm test:watch`     | Vitest in watch mode                                                                              |
| `pnpm typecheck`      | `tsc -b` for node + web projects                                                                  |
| `pnpm lint`           | ESLint (strict typed + security bans)                                                             |
| `pnpm format`         | Prettier write                                                                                    |
| `pnpm fuse:dev`       | Apply the security fuses to the **dev** Electron binary                                           |
| `pnpm no-listen`      | AC-4 smoke: launch the built app and assert zero LISTEN sockets                                   |
| `pnpm release <part>` | Bump version (`patch`/`minor`/`major`), commit, tag, push → Release workflow builds the installer |

## Production build

Build the app and package an unsigned NSIS installer:

```bash
pnpm install
pnpm build
pnpm exec electron-builder --win nsis --x64 --publish never
```

Output: `dist-release/ServeProPrintAgent-Setup-0.1.6.exe` (plus `win-unpacked/`).

Before shipping a real release, check `docs/operations.md` §6. The important ones:

1. **No API URL is compiled in.** The operator enters the Laravel production URL on
   the agent's **Settings → Server** page during install; verify that step is in the
   install runbook (`docs/operations.md` §8).
2. Run the packaging gate on a clean tree:
   ```bash
   pnpm lint && pnpm typecheck && pnpm test && pnpm build
   node scripts/no-listen-smoke.mjs "dist-release/win-unpacked/ServePro Print Agent.exe"
   ```
3. Verify the SHA-256 of the installer.

Packaging is configured in `electron-builder.yml`: per-user assisted install (no
admin), `asar` with native modules unpacked, and production fuses (no `RunAsNode`, no
`NODE_OPTIONS`, no inspect arguments, asar integrity validation, app loads from asar
only).

### Release flow

```bash
pnpm release patch   # or minor / major
```

It refuses to run on a dirty tree, off `main`, behind origin, or with an existing tag.
On success it bumps `package.json`, commits, tags `vX.Y.Z`, and pushes. The Release
workflow then runs the full gate, packages the installer, smokes the packaged exe for
zero listeners, writes checksums, and creates the GitHub Release.

There is **no auto-updater** (unsigned auto-update is forbidden). Restaurants update
by running the new installer. SmartScreen shows "unknown publisher" until code signing
is adopted; that is expected.

## Configuration

Settings live in `%APPDATA%/ServePro Print Agent/` (DB, identity, printers, `settings.json`,
logs) and are edited via the agent UI:

- Server address (cloud API base URL, entered once; reset unpairs the device)
- Start minimized to tray (packaged builds only)
- Log level: `debug | info | warn | error`
- Launch at login

Environment overrides — local/testing only, never on a restaurant PC:

| Variable                   | Purpose                                                          |
| -------------------------- | ---------------------------------------------------------------- |
| `PRINT_AGENT_ALLOW_HTTP=1` | Allow a plain `http://` server address on the Settings page     |

Secrets (device tokens/keys) are stored DPAPI-protected in the `identity` store and
never logged or sent to the renderer. Logs are redacted and written to
`%APPDATA%/ServePro Print Agent/logs/` with 5 MiB rotation.

## Testing

- `pnpm test` is hermetic: unit tests, state-machine/crash-recovery tests, renderer
  byte assertions, and the deterministic fuzz corpus. No printer or backend needed.
- Automated live-backend E2E (optional, env-gated) pairs against a running Laravel
  backend and drives a job to `completed`:
  `docs/testing-with-virtual-printer.md` → Route A.
- Windows spooler byte-exact capture (release trains touching `native/spooler-raw/`):
  `powershell -ExecutionPolicy Bypass -File scripts/setup-capture-printer.ps1` (elevated),
  then `pnpm vitest run tests/spooler-raw-capture.test.ts`.

## Project layout

```
src/main/            Electron main process
  cloud-client/      WSS push + REST polling, pairing, acks, heartbeat
  jobs/              job engine + state machine
  local-store/       SQLite (jobs, config, migrations)
  render/            doc model v1 -> ESC/POS (pure, no I/O)
  transport/         tcp-raw, spooler-raw, registry, timeouts
  printers/          printer profiles, config apply, status polling
  security/          sender guard, no-listen guard
  services/          settings, logging, autolaunch
src/preload/         sandboxed contextBridge API (zod-validated)
src/renderer/        local React UI (Overview, Printers, Jobs, Diagnostics, Settings, Setup)
src/shared/          IPC contract, error codes, CSP
native/spooler-raw/  Win32 spooler RAW N-API shim
scripts/             release driver, fuses, no-listen smoke, dependency gate
tests/               Vitest suites + virtual printer/decoder helpers
docs/                contracts, ADRs, operations, testing guides
```

## Security posture

Enforced by code and CI tests:

- Sandboxed renderer, `contextIsolation: true`, `nodeIntegration: false`, restrictive CSP.
- No listening sockets (runtime guard + process smoke test).
- Strict zod validation at every boundary; unknown fields rejected; size caps.
- Control characters stripped before ESC/POS encoding (printer command injection).
- Typed, whitelisted IPC with a sender-frame URL allowlist per call.
- Dependency admission: MIT/Apache-2.0/BSD/ISC only, exact pins, build-script allowlist.

`docs/architecture.md` and `docs/api-contract.md` are the normative contracts; if code
and docs disagree, that is a bug.

## Troubleshooting

| Symptom                                                   | Fix                                                                                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Printer connection refused                                | Host is `127.0.0.1` — loopback is blocked; use the LAN IPv4                                                                                                                         |
| Agent can't reach backend                                 | Use `PRINT_AGENT_ALLOW_HTTP=1` for `http://`, and include `/api/agent/v1`                                                                                                           |
| Pairing fails `code_invalid` / `code_expired`             | Code is single-use and expires in 10 min — generate a new one                                                                                                                       |
| Printer never appears in the agent                        | Cloud config applies on push or within the 60 s refresh; confirm the agent is `online`                                                                                              |
| Job stuck at `sent_to_printer`                            | TCP `:9100` has no app-level ack — this is the documented ambiguity window, not a bug                                                                                               |
| Receipt missing in emulator UI                            | Check the emulator console; QR and raster images are not rendered                                                                                                                   |
| `EADDRINUSE: address already in use :::9100` (or `:3001`) | Another emulator is still running. Find its PID in `netstat -ano -p tcp` and stop it with `taskkill /PID <pid> /T /F`, or stop the other `pnpm emulators` / `pnpm dev:all` terminal |

## Docs

Start with [`docs/architecture.md`](docs/architecture.md) and
[`docs/adr.md`](docs/adr.md). Other useful references:
[`api-contract.md`](docs/api-contract.md), [`operations.md`](docs/operations.md),
[`job-engine.md`](docs/job-engine.md), [`render-pipeline.md`](docs/render-pipeline.md),
[`threat-model.md`](docs/threat-model.md),
[`testing-with-virtual-printer.md`](docs/testing-with-virtual-printer.md).

## License

Proprietary. Copyright (c) 2026 Mohammad Tanim. All rights reserved. The software
may not be modified, resold or redistributed. See [`LICENSE`](LICENSE).
Third-party components keep their own licenses (see [`build/README.md`](build/README.md)).
