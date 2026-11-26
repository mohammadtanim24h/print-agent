import { describe, expect, it } from 'vitest';
import {
  AckResultsResponseSchema,
  ApiErrorSchema,
  ConfigUpdateSchema,
  PairResponseSchema,
  PrintJobEnvelopeSchema,
  parseServerMessage,
} from '../src/main/cloud-client/schemas';
import { makePairResponse } from './helpers/cloud';
import { canonicalJson } from '../src/main/cloud-client/canonical-json';
import {
  verifyEnvelopeSig,
  decodeEd25519PublicKey,
  generateDeviceKeyPair,
} from '../src/main/cloud-client/envelope-sig';
import {
  makeConfig,
  makeConfigRaw,
  makeSignedEnvelope,
  PRINTER_ID,
  RESTAURANT_ID,
} from './helpers/cloud';

describe('canonicalJson', () => {
  it('sorts keys recursively and emits no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 0, y: null }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[2,{"y":null,"z":0}]},"b":1}',
    );
  });

  it('round-trips through JSON.parse', () => {
    const value = { z: 1, a: ['x', { m: 2.5, n: true }] };
    expect(JSON.parse(canonicalJson(value))).toEqual(value);
  });
});

describe('PrintJobEnvelopeSchema (contract §6 envelope matrix)', () => {
  it('accepts a valid signed envelope — sig verifies over the RAW wire job', () => {
    const { envelope, publicKeyRaw } = makeSignedEnvelope();
    const parsed = PrintJobEnvelopeSchema.parse(envelope);
    // Verification must use the untouched wire form: schema defaults
    // (emphasis/align/totals…) change the canonical bytes otherwise.
    expect(verifyEnvelopeSig(envelope.job, parsed.sig, publicKeyRaw)).toBe(true);
    expect(verifyEnvelopeSig(parsed.job, parsed.sig, publicKeyRaw)).toBe(false); // normalized form ≠ signed form
  });

  it('rejects an unknown envelope_version major with a structured classification', () => {
    const { envelope } = makeSignedEnvelope({ envelope_version: 2 });
    const msg = parseServerMessage(envelope);
    expect(msg).toMatchObject({ kind: 'unsupported_version', envelopeVersion: 2 });
  });

  it('classifies a missing job field as malformed', () => {
    const { envelope } = makeSignedEnvelope();
    const rest = { ...envelope };
    delete rest.job;
    expect(parseServerMessage(rest).kind).toBe('malformed');
  });

  it('rejects an oversized payload (> 200 lines)', () => {
    const { envelope } = makeSignedEnvelope({
      job: {
        payload: { lines: Array.from({ length: 201 }, (_, i) => ({ text: `line ${String(i)}` })) },
      },
    });
    expect(parseServerMessage(envelope).kind).toBe('malformed');
  });

  it('rejects unknown fields inside the job payload (strict)', () => {
    const { envelope } = makeSignedEnvelope({
      job: { sneaky: true },
    });
    expect(parseServerMessage(envelope).kind).toBe('malformed');
  });

  it('rejects a non-base64url / wrong-length signature', () => {
    const { envelope } = makeSignedEnvelope({ sig: 'not-a-real-sig!!' });
    const parsed = PrintJobEnvelopeSchema.safeParse(envelope);
    expect(parsed.success).toBe(false);
  });

  it('rejects a tampered job (sig no longer matches)', () => {
    const { envelope, publicKeyRaw } = makeSignedEnvelope();
    const parsed = PrintJobEnvelopeSchema.parse(envelope);
    const rawJob = envelope.job as Record<string, unknown>;
    const tampered = { ...rawJob, priority: 1 };
    expect(verifyEnvelopeSig(tampered, parsed.sig, publicKeyRaw)).toBe(false);
  });

  // §2 note 13 ruling (2026-11-09): verification canonicalizes the PARSED job,
  // so the REST pull path's framework re-encoding (`/` → `\/`, non-ASCII →
  // `\uXXXX`) after signing does not break verification.
  it('verifies a sig over REST-re-encoded wire bytes (transport-indifferent)', () => {
    const { envelope, publicKeyRaw } = makeSignedEnvelope({
      job: {
        payload: {
          header: { restaurant_name: 'Café Brûlée & Co', address_lines: [] },
          meta: { title: 'RECEIPT', order_ref: 'ord/1', created_at: '2026-10-22T10:00:00Z', order_time: '22 Oct 2026, 4:00 PM' },
          lines: [{ text: 'Crème brûlée 1/2 kg' }],
        },
      },
    });
    // Simulate the REST encoder: escape every `/` as `\/` and the non-ASCII
    // characters of the canonical text as \uXXXX escapes.
    const canonicalText = canonicalJson(envelope.job);
    const reEncodedText = canonicalText
      .replace(/\//g, '\\/')
      .replace(/é/g, '\\u00e9')
      .replace(/û/g, '\\u00fb')
      .replace(/è/g, '\\u00e8');
    expect(reEncodedText).not.toBe(canonicalText); // the transforms must bite
    expect(verifyEnvelopeSig(JSON.parse(reEncodedText), envelope.sig as string, publicKeyRaw)).toBe(
      true,
    );
  });

  it('rejects a signature made by a different key', () => {
    const { envelope } = makeSignedEnvelope();
    const parsed = PrintJobEnvelopeSchema.parse(envelope);
    const otherKey = generateDeviceKeyPair();
    expect(
      verifyEnvelopeSig(envelope.job, parsed.sig, decodeEd25519PublicKey(otherKey.publicKeyRaw)),
    ).toBe(false);
  });
});

describe('ConfigUpdateSchema', () => {
  it('accepts a valid config snapshot', () => {
    const parsed = ConfigUpdateSchema.parse(makeConfig(41));
    expect(parsed.config_version).toBe(41);
    expect(parsed.restaurant_uid).toBe(RESTAURANT_ID);
  });

  it('rejects a malformed restaurant_uid', () => {
    expect(
      ConfigUpdateSchema.safeParse(makeConfigRaw(2, { restaurant_uid: 'not-a-uuid' })).success,
    ).toBe(false);
  });

  it('rejects an invalid tcp transport address', () => {
    const config = makeConfigRaw(2, {
      printers: [
        {
          printer_id: PRINTER_ID,
          name: 'Bad',
          transport: {
            kind: 'tcp_raw',
            host: '192.168.1.87 admin',
            port: 9100,
            connect_timeout_ms: 3000,
            write_timeout_ms: 5000,
          },
          station: 'kitchen',
          copies_default: 1,
          codepage: 'cp437',
          cut_default: 'partial',
          duplicate_policy: 'ask_operator',
          status_polling: 'off',
        },
      ],
    });
    expect(ConfigUpdateSchema.safeParse(config).success).toBe(false);
  });

  it('rejects unknown transport kinds and unknown printer fields', () => {
    const base = makeConfig(2);
    const unknownKind = makeConfigRaw(2, {
      printers: [{ ...base.printers[0], transport: { kind: 'carrier_pigeon' } }],
    });
    expect(ConfigUpdateSchema.safeParse(unknownKind).success).toBe(false);
    const unknownField = makeConfigRaw(2, {
      printers: [{ ...base.printers[0], extra: 1 }],
    });
    expect(ConfigUpdateSchema.safeParse(unknownField).success).toBe(false);
  });

  it('defaults unicode_raster to false when the key is absent (§4 omitted-when-false)', () => {
    // Additive 2026-11-26 (§7 note 19): the server emits unicode_raster
    // ONLY when enabled, so pre-release server snapshots — which never
    // carry the key — keep parsing.
    const base = makeConfig(2);
    const { unicode_raster: _omitted, ...printerWithoutFlag } = base.printers[0];
    const parsed = ConfigUpdateSchema.parse(
      makeConfigRaw(2, { printers: [printerWithoutFlag] }),
    );
    expect(parsed.printers[0]?.unicode_raster).toBe(false);
  });

  it('keeps an explicit unicode_raster true and rejects a non-boolean value', () => {
    const base = makeConfig(2);
    const explicit = ConfigUpdateSchema.parse(
      makeConfigRaw(2, { printers: [{ ...base.printers[0], unicode_raster: true }] }),
    );
    expect(explicit.printers[0]?.unicode_raster).toBe(true);

    const nonBoolean = makeConfigRaw(2, {
      printers: [{ ...base.printers[0], unicode_raster: 'yes' }],
    });
    expect(ConfigUpdateSchema.safeParse(nonBoolean).success).toBe(false);
  });
});

describe('parseServerMessage classification', () => {
  it('classifies revoke and ping', () => {
    expect(parseServerMessage({ type: 'revoke', reason: 'manager_initiated' })).toEqual({
      kind: 'revoke',
      reason: 'manager_initiated',
    });
    expect(parseServerMessage({ type: 'ping' }).kind).toBe('ping');
  });

  it('classifies config_update envelopes', () => {
    const msg = parseServerMessage({ envelope_version: 1, ...makeConfig(7) });
    expect(msg).toMatchObject({ kind: 'config_update', config: { config_version: 7 } });
  });

  it('classifies garbage as malformed without throwing', () => {
    expect(parseServerMessage('nope').kind).toBe('malformed');
    expect(parseServerMessage({ type: 'print_job', job: null }).kind).toBe('malformed');
  });
});

describe('PairResponseSchema', () => {
  it('rejects a non-32-byte server signing key', () => {
    const bad = { ...makePairResponse(), server_signing_pubkey: 'AAAA' };
    expect(PairResponseSchema.safeParse(bad).success).toBe(false);
  });
});

describe('ApiErrorSchema', () => {
  it('parses the RFC 7807-style error body', () => {
    const parsed = ApiErrorSchema.parse({ error: { code: 'pairing_code_used', message: 'x' } });
    expect(parsed.error.code).toBe('pairing_code_used');
  });
});

describe('AckResultsResponseSchema (§7.1: 200 + per-ack results, not 204)', () => {
  it('accepts the documented results array', () => {
    const parsed = AckResultsResponseSchema.parse({
      results: [
        { job_id: '018f3c2e-0000-7000-8000-000000000005', result: 'applied' },
        { job_id: '018f3c2e-0000-7000-8000-000000000009', result: 'stale' },
      ],
    });
    expect(parsed.results).toHaveLength(2);
  });

  it('accepts every documented result value', () => {
    for (const result of ['applied', 'duplicate', 'stale', 'not_found', 'rejected'] as const) {
      expect(
        AckResultsResponseSchema.safeParse({
          results: [{ job_id: '018f3c2e-0000-7000-8000-000000000005', result }],
        }).success,
      ).toBe(true);
    }
  });

  it('rejects unknown result values and unknown fields', () => {
    expect(
      AckResultsResponseSchema.safeParse({
        results: [{ job_id: '018f3c2e-0000-7000-8000-000000000005', result: 'printed' }],
      }).success,
    ).toBe(false);
    expect(AckResultsResponseSchema.safeParse({ results: [], extra: 1 }).success).toBe(false);
  });
});
