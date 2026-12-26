# Production Readiness — Remaining Work

Working checklist for taking the agent from "feature-complete on paper" to
production. Work items top-to-bottom within each category; categories are
ordered by priority. Each item lists what to do, where, and how it closes.

Legend: `[ ]` open · `[x]` done · **Depends on** other items · **Closes with**
the acceptance evidence required before ticking.

---

## A. Blocking — functional gaps in the agent

### A1. Apply cloud config to printers (FR-16)

- **Status:** done (2026-10-28) — apply pipeline in `agent-runtime.ts`
  (`applyConfig`) + `printers/config-apply.ts` + `PrinterStore.replaceCloud`;
  source-tagged merge policy documented in api-contract §4. Evidence:
  `tests/config-apply.test.ts`, `tests/printer-store.test.ts` (replaceCloud),
  runtime wiring tests in `tests/agent-runtime.test.ts` ("AgentRuntime config
  application (FR-16)"), regression-ignored test at the runtime guard.
- **What:** server `config_update` / `GET /config` snapshots must drive the
  printer store atomically: create/update/remove printers from the
  `printers[]` array (§4 shape) on `config_version` increase, keyed by
  `printer_id`. Decide and document the merge policy with locally-added
  printers (local-only entries: keep? flag as unmanaged?).
- **Files:** `src/main/agent-runtime.ts`, `src/main/printers/store.ts`,
  `src/main/local-store/config-store.ts`.
- **Closes with:** unit tests for apply/rollback/partial-failure + a
  config-regression-ignored test (contract §6), runtime wiring test proving a
  `config_update` over the cloud client mutates the printer store.

### A2. Spooler transport — `spooler_raw` (P7)

- **Status:** done — agent side (2026-10-29). Own N-API shim in
  `native/spooler-raw/` + `transport/spooler-raw.ts` + registry/schema/
  config-apply support + UI dropdown + `printers:list-system` IPC. Evidence:
  `tests/spooler-raw.test.ts` (fake bridge), `tests/spooler-native.test.ts`,
  registry/schema/config-apply/IPC/UI tests, and the opt-in file-port capture
  `tests/spooler-raw-capture.test.ts` (`scripts/setup-capture-printer.ps1`).
  Byte-exact capture evidence recorded 2026-11-02 (operations.md §6): a POS
  job through the packaged app delivered 424 byte-exact ESC/POS bytes via a
  Standard TCP/IP capture port. Byte-exact-vs-real-hardware evidence remains
  open as R-VAL-4 (B1); P7's "driver inventory" deliverable also stays with B1.
- **What:** N-API/FFI shim or `node-thermal-printer` spooler path sending RAW
  datatype to a named Windows printer (`windows_printer_name`), per ADR-4.
  File-port capture tests (ADR-10) instead of driver-dependent assertions.
- **Depends on:** nothing (parallel with A1).
- **Closes with:** byte-exact capture tests vs a local file-port printer,
  flagged R-VAL-4 pending hardware validation (B1).

### A3. Server-side WSS endpoint (servepro-api — cross-team)

- **Status:** agent side revived (2026-11-08, spec
  `docs/superpowers/specs/2026-11-08-wss-revival-design.md`); since
  **2026-11-14 the §1 channel is DEFAULT-ON** — the `PRINT_AGENT_ENABLE_WSS`
  opt-in flag was removed once the server gates closed (api-contract §1
  amendment 2026-11-14). The runtime constructs the channel unconditionally
  (an unpaired agent never dials) and passes it to the poller's existing
  `channel` slot; REST polling is the fallback + control plane.
  Evidence: `tests/agent-runtime.test.ts` ("AgentRuntime WSS channel wiring
  (§1 — default on)"), `tests/runtime-wss-integration.test.ts` (full stack over a
  loopback socket), protocol legs pre-existing in `tests/cloud-ws-channel.test.ts`,
  `tests/cloud-poller.test.ts`, `tests/cloud-ws-integration.test.ts`. AC-4
  no-listen smoke verified green 2026-11-08 with the flag on (outbound dial
  only; the default-on build needs a re-run of `pnpm no-listen` to re-pin AC-4,
  plus a durable CI leg — still a noted follow-up). The **server side** is
  specified in `docs/wss-server-spec.md` for servepro-api; its gates are
  cleared (IMPLEMENTED 2026-11-09, §6 matrix feature-tested, 24 h soak PASSED
  2026-11-13 over plain `ws://` on Docker staging — `docs/wss-server-spec.md`
  §10). Remaining server step: the production `wss://` topology on a real
  Linux host.
- **What (retained for a future revival):** implement
  `wss://<host>/agent/v1/ws` per `docs/api-contract.md` §1 as amended
  2026-10-30: token auth on upgrade (401 on bad token), close `4401` for auth
  failures, claim-on-send job delivery mirroring the pull-claim lease (§7
  note 6), ingest §3.2 heartbeats with `connection: "wss"`, respond to ws
  pings (RFC 6455 default), push revoke/config envelopes.
- **Closes with (if revived):** Laravel feature tests mirroring the §6 WSS
  matrix rows; a live agent (dev build) holding a socket > 24 h against
  staging.

---

## B. Blocking — validation (no new code, real evidence)

### B1. Hardware validation matrix (P9) — R-VAL-1…9

- **Status:** all open — `docs/printer-compatibility.md` §6.
- **What:** physical fleet pass/fail per item: R-VAL-1 codepage round-trip,
  R-VAL-2 cut variants, R-VAL-3 DLE EOT status, R-VAL-4 spooler RAW,
  R-VAL-6 throughput burst, R-VAL-7 autoreconnect,
  R-VAL-8 paper-out/cover-open mid-stream,
  R-VAL-9 logo pipeline. (R-VAL-5 direct USB is dropped — ADR-17.) Produce the per-model
  config preset catalog.
- **Depends on:** A2 for R-VAL-4.
- **Closes with:** results recorded in `printer-compatibility.md` §6 with
  pass/fail per model; presets shipped in config defaults.

### B2. Windows release smoke train

- **Status:** Win10 19045 leg closed (2026-11-02, operations.md §6). NSIS
  install smoke (per-user assisted wizard), upgrade smoke 0.1.1 → 0.1.2 with
  `%APPDATA%\ServePro Print Agent` userData preserved, no-listen smoke on both the
  unpacked and installed builds (AC-4), and the full packaged functional pass
  against the live local Laravel backend: pairing → online → cloud config
  apply → POS order job → render → **tcp_raw and spooler_raw** prints (ESC/POS
  captured byte-exact on both transports) → ack chain to `completed` → revoke
  wipe. The "blocked on a staging backend" note is resolved for functional
  evidence: the local servepro-api checkout served as the live backend (6
  cross-repo contract bugs found and fixed both sides — see operations.md §6
  and the 2026-10-31/11-02 smoke records). Still open: the **Win11 23H2
  install/upgrade leg** (needs a Win11 box/VM). The former **ops §6 item 4**
  blocker (a compiled-in production API URL) no longer applies: since
  2026-12-08 the agent ships with no API URL and the operator enters it on
  Settings → Server, where it is tested before saving and Reset un-pairs the
  device.
- **What:** package the current main (electron-builder NSIS, unsigned manual
  distribution per ADR-14), install/upgrade smoke on Win10 19045 and Win11;
  verify pairing → cloud poll → test print (tcp_raw + spooler_raw) → revoke
  wipe. Run the ops §6 checklist and the no-listen smoke on the packaged
  build.
- **Closes with:** checklist results recorded in `docs/operations.md` §6 for
  this release train (Win10 leg recorded 2026-11-02; Win11 leg outstanding).

---

## C. Should-have before pilot (P10)

### C1. Printer status polling in heartbeats (R-VAL-3 dependent)

- **Status:** agent implemented (2026-10-30) — `status()` DLE EOT probe on an
  ephemeral socket in `tcp-raw`, `printers/status-poller.ts` (TTL cache, ~30 s,
  `statusPolling === 'auto'` + tcp_raw gate default off), runtime heartbeat/ack
  wiring. Evidence: `tests/status-poller.test.ts` (parser + fuzz + poller),
  `tests/tcp-raw.test.ts` (probe), `tests/agent-runtime.test.ts` ("printer status
  polling (C1)"). Still open: the emulator- or hardware-level status assertion
  (emulator not yet in the tree — hermetic mock-socket integration is the current
  CI-able equivalent) and the R-VAL-3 fleet validation in B1 that decides which
  models get flipped to `auto`.
- **What:** best-effort DLE EOT / ASB status poll per printer feeding the
  §3.2 heartbeat `printers[].health` and the ack `printer_status` field.
  Hardware-gated: only enable per model after B1/R-VAL-3 confirms which
  fleet models actually answer; gate behind config, marked R-VAL-3.
- **Depends on:** B1 (R-VAL-3 evidence).
- **Closes with:** heartbeat integration test asserting real status values
  from the escpos-emulator's status simulation; config gate default `off`
  until validated.

### C2. Load burst test (R-VAL-6)

- **Status:** CI burst test done (2026-10-30) — `tests/burst-load.test.ts`:
  10 signed envelopes delivered in one poll response across two tcp_raw
  printers (5+5), asserting per-printer FIFO order (decoded ESC/POS output),
  full ack drain (accepted + completed for every burst job id), zero
  ambiguous/failed/rejected, and queue depth back to 0. Shared runtime
  harness extracted to `tests/helpers/runtime-harness.ts`. A single-job
  end-to-end run against the live local backend was recorded 2026-10-31/11-02
  (B2 smoke records); the recorded **burst** run against staging remains
  open — no staging environment exists yet (runnable sooner against the
  local backend if the team accepts that evidence).
- **What:** 10 jobs in 5 s through the engine over the poll delivery path:
  no ordering regressions, ack buffer drains, ambiguous-rate stays zero.
  (WSS push path: default-on since 2026-11-14 — the burst leg now exercises
  whichever path delivers; a dedicated WSS-push burst leg remains open until
  the production Linux deployment, per `docs/wss-server-spec.md`.)
- **Depends on:** nothing.
- **Closes with:** CI-able burst test green + a recorded run against staging.

### C3. Staged pilot with monitoring

- **Status:** open — final P10 exit.
- **What:** 2–3 restaurants on a packaged build; watch `last_seen_at`
  online-staleness alerts, ack result distribution (`applied|duplicate|
  stale|not_found|rejected`), ambiguous-job rate, poll backoff churn
  (REST cycle failure rate). Define abort/rollback criteria before
  starting.
- **Depends on:** A1, A2, B1, B2, C1, C2.
- **Closes with:** PRD §8 success metrics met during the pilot window.

---

## D. Deferred (tracked, not blocking)

| Item | Reference | Note |
| ---- | --------- | ---- |
| `/diagnostics` log-bundle upload | api-contract §7 note 4 | Blocked on support tooling existing; additive endpoint later |
| Direct USB transport | ADR-4, ADR-17, R-VAL-5 | Dropped — USB printers use Windows spooler RAW (`spooler_raw`) with the vendor driver installed |
| WSS proxy support | — | Polling fallback covers proxied networks; revisit on pilot feedback |
| Reconnect/dial counters in diagnostics UI | — | Nice-to-have observability; no contract surface yet |
| Concurrent-write hardening for `writeAtomic` | settings-fs.ts fixed `.tmp` path | Done (2026-10-30) — per-path write queue + unique tmp names + crash-orphan sweep + EPERM/EBUSY rename retry; evidence `tests/settings-fs.test.ts`, spec `docs/superpowers/specs/2026-10-30-writeatomic-hardening-design.md` |

---

## Suggested order

B2 → B1 → C1 → C2 → C3. (A3: agent side revived 2026-11-08 — see A3; the server
side follows `docs/wss-server-spec.md` and is not on the agent's critical path.)
