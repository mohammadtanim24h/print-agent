import { z } from 'zod';

/**
 * The complete IPC surface between renderer and main. Single source of truth:
 * preload exposes exactly these channels, main handles exactly these channels,
 * request payloads are validated with these strict schemas (unknown fields
 * rejected). Size caps: the only string payloads are the 8-char pairing code
 * (`pair:with-code`), UUIDs (printer/job ids) and bounded enums (log levels);
 * no free text crosses IPC.
 * Every future string-bearing schema MUST declare `.max()` bounds
 * (CLAUDE.md rule 3).
 */

export const Channel = {
  GetAgentInfo: 'app:info',
  GetSettings: 'settings:get',
  SetLaunchAtLogin: 'settings:set-launch-at-login',
  SettingsUpdate: 'settings:update',
  SettingsSetApiBaseUrl: 'settings:set-api-base-url',
  SettingsTestApiBaseUrl: 'settings:test-api-base-url',
  HideWindow: 'window:hide',
  QuitApp: 'app:quit',
  AgentSnapshot: 'agent:snapshot',
  PairWithCode: 'pair:with-code',
  AgentUnpair: 'agent:unpair',
  PrintersList: 'printers:list',
  PrintersAdd: 'printers:add',
  PrintersUpdate: 'printers:update',
  PrintersRemove: 'printers:remove',
  PrintersTest: 'printers:test',
  PrintersListSystem: 'printers:list-system',
  JobsList: 'jobs:list',
  JobsRetry: 'jobs:retry',
  JobsReprint: 'jobs:reprint',
  DiagnosticsReport: 'diagnostics:report',
  DiagnosticsChecks: 'diagnostics:checks',
  LogsRecent: 'logs:recent',
} as const;
export type Channel = (typeof Channel)[keyof typeof Channel];

const noPayload = z.undefined();

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

const printerIdPayload = z.strictObject({ printerId: z.uuid() });

export const RequestSchemas = {
  [Channel.GetAgentInfo]: noPayload,
  [Channel.GetSettings]: noPayload,
  [Channel.SetLaunchAtLogin]: z.strictObject({ enabled: z.boolean() }),
  // Partial patch: every field optional; an empty object is a valid no-op.
  [Channel.SettingsUpdate]: z.strictObject({
    startMinimized: z.boolean().optional(),
    logLevel: z.enum(LOG_LEVELS).optional(),
  }),
  // Operator-entered API base URL (settings page). `null` = reset: main wipes
  // the pairing and clears the address so it can be entered again. Shape and
  // scheme are validated in main (only https, or http for local testing).
  [Channel.SettingsSetApiBaseUrl]: z.strictObject({
    url: z.string().min(1).max(2048).nullable(),
  }),
  // Reachability probe for an address the operator is about to save. Read-only
  // on the main side: it never stores or pairs. Scheme validated in main like
  // the set path, so `http://` is refused unless the local-testing flag is on.
  [Channel.SettingsTestApiBaseUrl]: z.strictObject({
    url: z.string().min(1).max(2048),
  }),
  [Channel.HideWindow]: noPayload,
  [Channel.QuitApp]: noPayload,
  [Channel.AgentSnapshot]: noPayload,
  [Channel.PairWithCode]: z.strictObject({ code: z.string().regex(/^[A-Z0-9]{8}$/) }),
  [Channel.AgentUnpair]: noPayload,
  [Channel.PrintersList]: noPayload,
  // draft validated by PrinterDraftSchema in the printer store
  [Channel.PrintersAdd]: z.strictObject({ draft: z.unknown() }),
  [Channel.PrintersUpdate]: z.strictObject({ printerId: z.uuid(), draft: z.unknown() }),
  [Channel.PrintersRemove]: printerIdPayload,
  [Channel.PrintersTest]: printerIdPayload,
  [Channel.PrintersListSystem]: noPayload,
  [Channel.JobsList]: noPayload,
  [Channel.JobsRetry]: z.strictObject({ jobId: z.uuid() }),
  [Channel.JobsReprint]: z.strictObject({ jobId: z.uuid() }),
  [Channel.DiagnosticsReport]: noPayload,
  [Channel.DiagnosticsChecks]: noPayload,
  [Channel.LogsRecent]: noPayload,
} as const satisfies Record<Channel, z.ZodType>;

export type RequestOf<C extends Channel> = z.output<(typeof RequestSchemas)[C]>;

/**
 * Main → renderer push events (webContents.send). These are signals only:
 * the renderer re-fetches state through the request channels above, so no
 * payload data needs to cross the boundary beyond the bounded reason enum.
 * The preload validates every push payload against PushSchemas before the
 * listener ever runs (CLAUDE.md rule 3 applies to both IPC directions).
 */
export const PushEvent = {
  /** Emitted on connection-state transitions, after pair/unpair, after a
   *  cloud config apply (dashboard-side printer changes), and when a
   *  printer's polled health value changes (C1 status poller). */
  SnapshotChanged: 'push:snapshot-changed',
} as const;
export type PushEvent = (typeof PushEvent)[keyof typeof PushEvent];

export const SNAPSHOT_CHANGE_REASONS = ['connection', 'pairing', 'config', 'printer_status'] as const;
export type SnapshotChangeReason = (typeof SNAPSHOT_CHANGE_REASONS)[number];

export const PushSchemas = {
  [PushEvent.SnapshotChanged]: z.strictObject({ reason: z.enum(SNAPSHOT_CHANGE_REASONS) }),
} as const satisfies Record<PushEvent, z.ZodType>;

/** Derived from the schema — main.ts and preload must not re-declare it. */
export type SettingsUpdatePayload = RequestOf<(typeof Channel)['SettingsUpdate']>;

export const CONNECTION_STATES = [
  'unpaired',
  'connecting',
  'online',
  'offline',
  'revoked',
] as const;

export const AgentInfoSchema = z.strictObject({
  name: z.string(),
  version: z.string(),
  connectionState: z.enum(CONNECTION_STATES),
});

export const AppSettingsSchema = z.strictObject({
  launchAtLogin: z.boolean(),
  /** Cloud API base URL (e.g. `https://print-api.example/api/agent/v1`),
   *  entered once from the settings page — never from the environment. null =
   *  not configured yet; the agent stays inert until an operator sets it. */
  apiBaseUrl: z.string().max(2048).nullable().default(null),
  startMinimized: z.boolean().default(true),
  logLevel: z.enum(LOG_LEVELS).default('info'),
  /** Non-secret: when the device was paired (RFC 3339), null before pairing. */
  pairedAt: z.string().nullable().default(null),
  /** FR-16 marker: config_version of the last SUCCESSFULLY applied cloud
   *  config. -1 = none. Read by the runtime's config guard; the renderer
   *  never sets it (main-only concern living in the shared schema because
   *  the settings file is one schema). */
  appliedConfigVersion: z.number().int().default(-1),
  /** FR-16: restaurant_uid the appliedConfigVersion marker belongs to (from
   *  the config snapshot, §4). null = none. config_version counters are
   *  scoped per restaurant — a uid change means the backend's counter space
   *  was reset (DB reseed / server switch), so the marker must not apply. */
  appliedConfigRestaurantUid: z.string().nullable().default(null),
});

export type AgentInfo = z.output<typeof AgentInfoSchema>;
export type AppSettings = z.output<typeof AppSettingsSchema>;
