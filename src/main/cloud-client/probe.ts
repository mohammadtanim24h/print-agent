/**
 * Unauthenticated reachability probe for the operator-entered server address
 * (Settings → Server → Test connection).
 *
 * `GET /jobs` without device credentials is the cheapest honest signal: the
 * agent API answers 401 for every scoped route (api-contract §3.3), so a 401
 * proves DNS, TLS and the versioned path in one request, while creating
 * nothing server-side. No Authorization header is sent, so a mistyped or
 * hostile host never sees a device token.
 */

import { describeInvalidBaseUrl, normalizeApiBaseUrl } from './http-transport';

export interface ProbeResult {
  readonly ok: boolean;
  readonly detail: string;
}

export interface ProbeOptions {
  readonly allowInsecureHttp?: boolean;
  readonly timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  readonly fetchImpl?: typeof fetch;
}

const PROBE_PATH = '/jobs';
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

/** Node surfaces certificate failures as `cause.code` on the fetch TypeError. */
const TLS_CODES: ReadonlySet<string> = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function causeCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const cause: unknown = (error as { cause?: unknown }).cause;
  if (typeof cause !== 'object' || cause === null) return undefined;
  const code: unknown = (cause as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function networkDetail(error: unknown): string {
  const code = causeCode(error);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'The server name did not resolve. Check the address and the network connection of this PC.';
  }
  if (code === 'ECONNREFUSED') {
    return 'The server refused the connection. Check the port and that the service is running.';
  }
  if (code !== undefined && TLS_CODES.has(code)) {
    return 'The TLS certificate for that address could not be verified.';
  }
  return 'Could not reach the server. Check the address, the network and any firewall.';
}

function describeStatus(status: number, elapsedMs: number): ProbeResult {
  if (status === 401) {
    return {
      ok: true,
      detail: `Reached the agent API in ${String(elapsedMs)} ms. It asked for device credentials, which is expected before pairing.`,
    };
  }
  if (status === 403) {
    return {
      ok: false,
      detail: 'The server refused the probe (HTTP 403). Check the address with your SaaS provider.',
    };
  }
  if (status === 404) {
    return {
      ok: false,
      detail: 'The host answered, but no agent API is at that path. Check the /api/agent/v1 suffix.',
    };
  }
  if (status === 429) {
    return {
      ok: false,
      detail: 'The server is rate limiting requests right now (HTTP 429). Try again in a minute.',
    };
  }
  if (status >= 500) {
    return {
      ok: false,
      detail: `The server answered with HTTP ${String(status)} — it may be down. Try again later.`,
    };
  }
  return {
    ok: false,
    detail: `Reached a server, but it answered HTTP ${String(status)} instead of the agent API. Check the address suffix.`,
  };
}

export async function probeApiBaseUrl(
  raw: string,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  let base: string;
  try {
    base = normalizeApiBaseUrl(raw, options.allowInsecureHttp === true);
  } catch (error) {
    return { ok: false, detail: describeInvalidBaseUrl((error as { detail?: unknown }).detail) };
  }

  const fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  const startedAt = Date.now();
  let res: Response;
  try {
    res = await fetchImpl(`${base}${PROBE_PATH}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return {
        ok: false,
        detail: `No answer within ${String(Math.round(timeoutMs / 1000))} s. Check the address, the network and any firewall.`,
      };
    }
    return { ok: false, detail: networkDetail(error) };
  }

  // The body is never read: status alone decides the outcome, and an unread
  // body from an arbitrary host must not be buffered into memory.
  void res.body?.cancel().catch(() => undefined);
  return describeStatus(res.status, Date.now() - startedAt);
}
