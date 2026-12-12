import { app, ipcMain, protocol, safeStorage, type BrowserWindow } from 'electron';
import electronLog from 'electron-log/main';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  Channel,
  PushEvent,
  RequestSchemas,
  type AppSettings,
  type SettingsUpdatePayload,
} from '../shared/ipc-contract';
import { createAgentRuntime } from './agent-runtime';
import { describeInvalidBaseUrl, normalizeApiBaseUrl } from './cloud-client/http-transport';
import { probeApiBaseUrl } from './cloud-client/probe';
import { closeDatabase, openDatabase } from './local-store/db';
import { migrate } from './local-store/migrations';
import { createSenderGuard } from './security/sender-guard';
import { installNoListenGuard } from './security/no-listen-guard';
import {
  RENDERER_ORIGIN_PREFIX,
  RENDERER_SCHEME,
  rendererContentType,
  rendererSchemePrivileges,
  resolveRendererUrl,
} from './security/renderer-protocol';
import { createIpcRouter } from './ipc/register';
import { createLogger, getRecentLogLines, setupLogging } from './services/logger/logger';
import { createSettingsStore } from './services/settings';
import { createNodeSettingsAdapter } from './services/settings-fs';
import { applyLaunchAtLogin } from './services/autolaunch';
import { createMainWindow } from './window';
import { createTray, type TrayController } from './tray';

// PRD AC-4, threat model T3: any inbound server socket throws immediately.
installNoListenGuard(net.Server.prototype);
// Sandboxed renderers, process-wide, before app.ready.
app.enableSandbox();
// The renderer is served over a privileged custom scheme (see module docs);
// registration must happen before app.ready.
protocol.registerSchemesAsPrivileged(rendererSchemePrivileges);

/** Operator-facing reason for a rejected server address; the machine code is
 *  stable and the message is agent-authored (safe to display). */
function apiBaseUrlRejection(detail: unknown): Error {
  return Object.assign(new Error(describeInvalidBaseUrl(detail)), { code: 'invalid_server_url' });
}

let quitting = false;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // A second copy is already running; the OS hands the launch over to it.
  app.quit();
} else {
  void start();
}

async function start(): Promise<void> {
  setupLogging();
  const log = createLogger('main');

  await app.whenReady();

  // Renderer origin (threat model T3): the app:// handler serves bytes only
  // from out/renderer via fs-level asar reads; traversal and foreign hosts
  // never resolve (resolveRendererUrl). Dev uses the vite server instead.
  const rendererRoot = join(app.getAppPath(), 'out/renderer');
  protocol.handle(RENDERER_SCHEME, async (request) => {
    const filePath = resolveRendererUrl(rendererRoot, request.url);
    if (filePath === undefined) return new Response('forbidden', { status: 403 });
    try {
      const data = await readFile(filePath);
      return new Response(new Uint8Array(data), {
        headers: { 'content-type': rendererContentType(filePath) },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });

  const devServerUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  if (!app.isPackaged && devServerUrl === undefined) {
    log.warn('dev mode without ELECTRON_RENDERER_URL; loading bundled files');
  }

  const settings = await createSettingsStore({
    filePath: join(app.getPath('userData'), 'settings.json'),
    adapter: createNodeSettingsAdapter(),
    report: (message) => {
      log.warn(message);
    },
  });
  electronLog.transports.file.level = settings.get().logLevel;
  applyLaunchAtLogin(app, settings.get().launchAtLogin);

  // The database is owned here (main), not by the runtime: opened + migrated
  // before the runtime, closed on quit (before-quit below).
  const dbFile = join(app.getPath('userData'), 'print-agent.db');
  const db = openDatabase({ file: dbFile });
  migrate(db);

  // The cloud API base URL is entered ONCE by the operator on the Settings
  // page (settings.json `apiBaseUrl`) — never read from the environment. The
  // runtime receives a resolver, not a value, so a first-time set takes effect
  // on the next request without a restart.
  // Escape hatch for a local/staging Laravel backend over plain http. Opt-in
  // via env on ANY build (dev or packaged) — smoke-testing an installed build
  // against a local backend is a release-checklist step. NEVER set
  // PRINT_AGENT_ALLOW_HTTP on a restaurant PC: it downgrades the transport to
  // plaintext. It only widens what the UI accepts, it never supplies the
  // address itself.
  const ALLOW_INSECURE_HTTP = process.env['PRINT_AGENT_ALLOW_HTTP'] === '1';
  if (ALLOW_INSECURE_HTTP) {
    log.warn('PRINT_AGENT_ALLOW_HTTP=1 — transport downgraded to plain http; local testing only');
  }

  // §1 push channel (default ON since api-contract §1 amendment 2026-11-14 —
  // no opt-in flag; the runtime constructs the channel unconditionally and an
  // unpaired agent never dials). The former PRINT_AGENT_ENABLE_WSS env gate
  // was removed once the servepro-api endpoint cleared §9 acceptance.

  // Assigned after createMainWindow below; the runtime may emit before the
  // window exists (first poll cycle) — those signals are dropped, which is
  // fine: the renderer fetches a fresh snapshot when it loads.
  let mainWindow: BrowserWindow | null = null;

  const runtime = await createAgentRuntime({
    db,
    settings,
    paths: {
      dbFile,
      identityKvFile: join(app.getPath('userData'), 'identity-kv.json'),
      printersFile: join(app.getPath('userData'), 'printers.json'),
    },
    log,
    agentVersion: app.getVersion(),
    deviceName: hostname(),
    safeStorage,
    cloud: {
      baseUrl: () => settings.get().apiBaseUrl,
      ...(ALLOW_INSECURE_HTTP ? { allowInsecureHttp: true } : {}),
    },
    onSnapshotChanged: (reason) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(PushEvent.SnapshotChanged, { reason });
      }
    },
  });
  // Crash recovery + first poll cycle; no-op while unpaired.
  runtime.start();

  const window = createMainWindow(log, devServerUrl !== undefined ? { devServerUrl } : {}, {
    shouldCloseToTray: () => !quitting,
    // Dev workflow always shows the window; production honors the setting.
    startMinimized: settings.get().startMinimized && devServerUrl === undefined,
  });
  mainWindow = window;

  const tray: TrayController = createTray({
    app,
    // Windows ignores the BrowserWindow icon once an AppUserModelID is set, so
    // the window/tray icon path (not the AUMID) carries the brand mark in dev.
    dev: devServerUrl !== undefined,
    launchAtLogin: () => settings.get().launchAtLogin,
    setLaunchAtLogin: (enabled) => {
      void settings
        .set({ launchAtLogin: enabled })
        .then(() => {
          applyLaunchAtLogin(app, enabled);
        })
        .catch((error: unknown) => {
          log.error('failed to persist launch-at-login', error);
        });
    },
    showWindow: () => {
      window.show();
      window.focus();
    },
    log: (message) => {
      log.info(message);
    },
  });

  // Trust boundary: only our own bundled/dev-server renderer may call IPC.
  const guard = createSenderGuard({
    allowedUrlPrefixes:
      devServerUrl !== undefined
        ? [`${devServerUrl.replace(/\/+$/, '')}/`, RENDERER_ORIGIN_PREFIX]
        : [RENDERER_ORIGIN_PREFIX],
    log: (message) => {
      log.warn(message);
    },
  });

  // Record<Channel, ...> (not Record<string, ...>) so the compiler rejects the
  // map if a contract channel is added without a handler.
  const handlers: Record<Channel, (payload: never) => unknown> = {
    [Channel.GetAgentInfo]: () => runtime.agentInfo(),
    [Channel.GetSettings]: () => settings.get(),
    [Channel.SetLaunchAtLogin]: async ({ enabled }: { enabled: boolean }) => {
      const next = await settings.set({ launchAtLogin: enabled });
      applyLaunchAtLogin(app, enabled);
      tray.refresh();
      log.info('launch-at-login changed', { enabled });
      return next;
    },
    [Channel.SettingsUpdate]: async (patch: SettingsUpdatePayload) => {
      // zod's optional() output allows explicit undefined, which
      // exactOptionalPropertyTypes forbids on Partial<AppSettings> — strip it.
      const clean: Partial<AppSettings> = {};
      if (patch.startMinimized !== undefined) clean.startMinimized = patch.startMinimized;
      if (patch.logLevel !== undefined) clean.logLevel = patch.logLevel;
      // Empty patches (e.g. launchAtLogin-only updates from the renderer)
      // return current settings without a redundant disk write.
      const next = Object.keys(clean).length === 0 ? settings.get() : await settings.set(clean);
      if (clean.logLevel !== undefined) {
        electronLog.transports.file.level = next.logLevel;
        log.info('log level changed', { level: next.logLevel });
      }
      return next;
    },
    [Channel.SettingsSetApiBaseUrl]: async ({ url }: { url: string | null }) => {
      if (url === null) {
        // Reset: the stored credentials belong to the old server, so the
        // pairing is wiped first; the address is then cleared for re-entry.
        await runtime.unpair();
        const cleared = await settings.set({ apiBaseUrl: null });
        log.info('server address reset; device unpaired');
        return cleared;
      }
      let normalized: string;
      try {
        normalized = normalizeApiBaseUrl(url, ALLOW_INSECURE_HTTP);
      } catch (error) {
        throw apiBaseUrlRejection((error as { detail?: unknown }).detail);
      }
      const next = await settings.set({ apiBaseUrl: normalized });
      log.info('server address configured');
      return next;
    },
    [Channel.SettingsTestApiBaseUrl]: async ({ url }: { url: string }) => {
      // Reachability only: nothing is stored, nothing is paired, and no device
      // credential is sent (the probe deliberately answers 401).
      const result = await probeApiBaseUrl(url, { allowInsecureHttp: ALLOW_INSECURE_HTTP });
      log.info('server address probe finished', { ok: result.ok });
      return result;
    },
    [Channel.HideWindow]: () => {
      window.hide();
    },
    [Channel.QuitApp]: () => {
      log.info('quit requested from renderer');
      app.quit();
    },
    [Channel.AgentSnapshot]: () => runtime.snapshot(),
    [Channel.PairWithCode]: ({ code }: { code: string }) => runtime.pair(code),
    [Channel.AgentUnpair]: async () => {
      await runtime.unpair();
    },
    [Channel.PrintersList]: () => runtime.printers.list(),
    [Channel.PrintersAdd]: ({ draft }: { draft: unknown }) => runtime.printers.add(draft),
    [Channel.PrintersUpdate]: ({ printerId, draft }: { printerId: string; draft: unknown }) =>
      runtime.printers.update(printerId, draft),
    [Channel.PrintersRemove]: ({ printerId }: { printerId: string }) =>
      runtime.printers.remove(printerId),
    [Channel.PrintersTest]: ({ printerId }: { printerId: string }) =>
      runtime.printers.testPrint(printerId),
    [Channel.PrintersListSystem]: () => runtime.printers.systemPrinters(),
    [Channel.JobsList]: () => runtime.jobs.list(),
    [Channel.JobsRetry]: ({ jobId }: { jobId: string }) => runtime.jobs.retry(jobId),
    [Channel.JobsReprint]: ({ jobId }: { jobId: string }) => runtime.jobs.reprint(jobId),
    [Channel.DiagnosticsReport]: () => runtime.diagnostics.report(),
    [Channel.DiagnosticsChecks]: () => runtime.diagnostics.checks(),
    [Channel.LogsRecent]: () => getRecentLogLines(),
  };

  const router = createIpcRouter({
    guard,
    schemas: RequestSchemas,
    handlers,
    log: (message) => {
      log.warn(message);
    },
  });

  for (const channel of Object.values(Channel)) {
    ipcMain.handle(channel, (event, payload: unknown) =>
      router.dispatch(channel, payload, {
        senderFrame: event.senderFrame ? { url: event.senderFrame.url } : null,
      }),
    );
  }

  app.on('second-instance', () => {
    window.show();
    window.focus();
  });

  app.on('before-quit', () => {
    quitting = true;
    // Runtime owns no db handle; main closes the store after the final ack
    // flush. finally() guarantees the close even if stop() rejects.
    void runtime
      .stop()
      .catch((error: unknown) => {
        log.error('shutdown failed', error);
      })
      .finally(() => {
        try {
          closeDatabase(db);
        } catch (error: unknown) {
          log.error('db close failed', error);
        }
      });
  });

  // Tray application: closing the window keeps the core process alive.
  app.on('window-all-closed', () => undefined);

  log.info('started', {
    version: app.getVersion(),
    dev: devServerUrl !== undefined,
    launchAtLogin: settings.get().launchAtLogin,
  });
}
