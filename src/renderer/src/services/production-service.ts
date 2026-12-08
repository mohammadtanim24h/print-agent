import type { AgentService } from './agent-service';
import type { AppSettings } from '../../../shared/ipc-contract';

/** Renderer-safe subset of the stored settings (no config-version markers). */
function toUiSettings(s: AppSettings): {
  apiBaseUrl: string | null;
  launchAtLogin: boolean;
  startMinimized: boolean;
  logLevel: AppSettings['logLevel'];
} {
  return {
    apiBaseUrl: s.apiBaseUrl,
    launchAtLogin: s.launchAtLogin,
    startMinimized: s.startMinimized,
    logLevel: s.logLevel,
  };
}

/**
 * Production composition: every call is one validated IPC round-trip; the
 * main process owns all privileged work (network, printers, SQLite, secrets).
 */
export function createProductionService(): AgentService {
  const bridge = window.printAgent;
  return {
    getSnapshot: () => bridge.getSnapshot(),
    onSnapshotChanged: (listener) => bridge.onSnapshotChanged(listener),
    pairWithCode: (code) => bridge.pairWithCode(code),
    unpair: () => bridge.unpair(),
    getPrinters: () => bridge.getPrinters(),
    addPrinter: (draft) => bridge.addPrinter(draft),
    updatePrinter: (printerId, draft) => bridge.updatePrinter(printerId, draft),
    removePrinter: (printerId) => bridge.removePrinter(printerId).then(() => undefined),
    testPrint: (printerId) => bridge.testPrint(printerId),
    listSystemPrinters: () => bridge.listSystemPrinters(),
    getJobs: () => bridge.getJobs(),
    retryJob: (jobId) => bridge.retryJob(jobId),
    reprintJob: (jobId) => bridge.reprintJob(jobId),
    getSettings: async () => toUiSettings(await bridge.getSettings()),
    updateSettings: async (patch) => {
      // launchAtLogin keeps its dedicated channel (it drives the OS autolaunch
      // registration, not just the stored value); the rest goes to settings:update.
      if (patch.launchAtLogin !== undefined) {
        return toUiSettings(await bridge.setLaunchAtLogin(patch.launchAtLogin));
      }
      const applied = await bridge.updateSettings({
        ...(patch.startMinimized === undefined ? {} : { startMinimized: patch.startMinimized }),
        ...(patch.logLevel === undefined ? {} : { logLevel: patch.logLevel }),
      });
      return toUiSettings(applied);
    },
    setApiBaseUrl: async (url) => toUiSettings(await bridge.setApiBaseUrl(url)),
    testApiBaseUrl: (url) => bridge.testApiBaseUrl(url),
    getDiagnostics: () => bridge.getDiagnostics(),
    runConnectivityChecks: () => bridge.runConnectivityChecks(),
    getRecentLogs: () => bridge.getRecentLogs(),
  };
}
