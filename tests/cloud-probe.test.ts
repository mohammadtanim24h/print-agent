import { describe, expect, it, vi } from 'vitest';
import { probeApiBaseUrl } from '../src/main/cloud-client/probe';

const URL_OK = 'https://print-api.example.com/api/agent/v1';

function respond(status: number): typeof fetch {
  return vi.fn(() => Promise.resolve(new Response(null, { status })));
}

function failWith(error: Error): typeof fetch {
  return vi.fn(() => Promise.reject(error));
}

describe('probeApiBaseUrl', () => {
  it('treats an unauthenticated 401 as reachable — the agent API asks for credentials', async () => {
    const fetchImpl = respond(401);
    const result = await probeApiBaseUrl(URL_OK, { fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.detail).toContain('asked for device credentials');
  });

  it('sends no credential: the probe request carries no Authorization header', async () => {
    const fetchImpl = respond(401);
    await probeApiBaseUrl(URL_OK, { fetchImpl });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${URL_OK}/jobs`);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(Object.keys(headers)).toEqual(['Accept']);
  });

  it('normalizes a trailing slash so the path is not doubled', async () => {
    const fetchImpl = respond(401);
    await probeApiBaseUrl(`${URL_OK}///`, { fetchImpl });
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[0]).toBe(`${URL_OK}/jobs`);
  });

  it('reports a wrong versioned path as a configuration problem', async () => {
    const result = await probeApiBaseUrl(URL_OK, { fetchImpl: respond(404) });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('/api/agent/v1');
  });

  it('reports other statuses as failures instead of a false success', async () => {
    for (const status of [200, 403, 429, 500, 502]) {
      const result = await probeApiBaseUrl(URL_OK, { fetchImpl: respond(status) });
      expect(result.ok, `status ${String(status)}`).toBe(false);
    }
  });

  it('explains a hostname that does not resolve', async () => {
    const error = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    const result = await probeApiBaseUrl(URL_OK, { fetchImpl: failWith(error) });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('did not resolve');
  });

  it('explains a refused connection', async () => {
    const error = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
    const result = await probeApiBaseUrl(URL_OK, { fetchImpl: failWith(error) });
    expect(result.detail).toContain('refused the connection');
  });

  it('explains an unverifiable TLS certificate', async () => {
    const error = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' },
    });
    const result = await probeApiBaseUrl(URL_OK, { fetchImpl: failWith(error) });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('certificate');
  });

  it('reports a timeout with the configured budget', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const result = await probeApiBaseUrl(URL_OK, {
      fetchImpl: failWith(timeout),
      timeoutMs: 2_000,
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('No answer within 2 s');
  });

  it('rejects a non-https address before any network call', async () => {
    const fetchImpl = respond(401);
    const result = await probeApiBaseUrl('http://print-api.test', { fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('must start with https://');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('allows plain http only when the local-testing flag is on', async () => {
    const fetchImpl = respond(401);
    const result = await probeApiBaseUrl('http://localhost:8090/api/agent/v1', {
      fetchImpl,
      allowInsecureHttp: true,
    });
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('fails loudly on an empty address instead of probing the host root', async () => {
    const fetchImpl = respond(401);
    const result = await probeApiBaseUrl('   ', { fetchImpl });
    expect(result.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('explains an incomplete address in plain words', async () => {
    const fetchImpl = respond(401);
    const result = await probeApiBaseUrl('http', { fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('does not look like a complete web address');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('names the specific reason a well-formed address is refused', async () => {
    const fetchImpl = respond(401);
    const credentials = await probeApiBaseUrl('https://user:secret@print-api.test/v1', {
      fetchImpl,
    });
    expect(credentials.detail).toContain('username and password');

    const query = await probeApiBaseUrl('https://print-api.test/v1?x=1', { fetchImpl });
    expect(query.detail).toContain('? or #');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
