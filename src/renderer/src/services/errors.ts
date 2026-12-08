/**
 * Operator-facing text for a rejected IPC call.
 *
 * Main serializes typed errors as `${code}: ${message}` (see ipc/register.ts)
 * and Electron wraps that in "Error invoking remote method '<channel>':
 * Error: …". Neither the wrapper nor the machine code means anything to an
 * operator, so only agent-authored validation wording is shown; every other
 * failure gets the caller's generic sentence instead of internal detail.
 */

/** Codes whose message is written for operators and safe to display. */
const DISPLAYABLE_CODES: ReadonlySet<string> = new Set(['invalid_server_url']);

export function ipcErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  const stripped = raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:Error:\s*)+/, '');
  const match = /^([a-z][a-z0-9_.-]*):\s*(\S[\s\S]*)$/.exec(stripped);
  if (match !== null && DISPLAYABLE_CODES.has(match[1] as string)) {
    return (match[2] as string).trim();
  }
  return fallback;
}
