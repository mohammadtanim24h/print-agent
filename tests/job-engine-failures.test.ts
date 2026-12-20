import { describe, expect, it } from 'vitest';
import { makeHarness, makeJob } from './helpers/job-engine-harness';
import { makeDoc } from './helpers/render';
import { FakeTransport, FakeTransportRegistry } from './helpers/fake-transport';
import { TransportError } from '../src/main/transport/errors';
import type { PrinterProfile } from '../src/main/printers/profile';
import type { TransportRegistry } from '../src/main/transport/registry';
import { isTerminal } from '../src/main/local-store/job-store';

async function drained(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** FakeTransport whose open() consults a callback per call — needed when the
 *  outcome must change between retries (FakeTransportRegistry freezes the
 *  script object captured on first use). One transport per printer, reused. */
class OpenScriptRegistry implements TransportRegistry {
  private readonly byPrinter = new Map<string, FakeTransport>();

  constructor(private readonly openErrorFor: (printerId: string) => Error | undefined) {}

  forPrinter(profile: PrinterProfile): FakeTransport {
    const existing = this.byPrinter.get(profile.printerId);
    if (existing !== undefined) return existing;
    const errFor = (): Error | undefined => this.openErrorFor(profile.printerId);
    const t = new (class extends FakeTransport {
      override open(): Promise<void> {
        this.opens += 1;
        const err = errFor();
        return err !== undefined ? Promise.reject(err) : Promise.resolve();
      }
    })({});
    this.byPrinter.set(profile.printerId, t);
    return t;
  }

  get(printerId: string): FakeTransport | undefined {
    return this.byPrinter.get(printerId);
  }
}

describe('engine failure semantics', () => {
  it('retries connect failures with backoff, then completes once the printer returns', async () => {
    let failFirst = 2; // first two opens fail
    const transports = new OpenScriptRegistry(() =>
      failFirst-- > 0 ? new TransportError('connect_refused', 'printer refused') : undefined,
    );
    const h = await makeHarness({ transports });
    try {
      h.engine.submit(makeJob(h.printerId));
      await drained();
      // attempt 1 failed → back to rendered, retry scheduled
      expect(h.engine.getJob('job-1')?.status).toBe('rendered');
      expect(h.acks.at(-1)?.status).toBe('rendered'); // no failed ack yet
      h.timers.shift()?.(); // fire retry 1 → open fails again
      await drained();
      expect(h.engine.getJob('job-1')?.status).toBe('rendered');
      h.timers.shift()?.(); // fire retry 2 → printer is back
      await drained();
      const row = h.engine.getJob('job-1');
      expect(row?.status).toBe('completed');
      expect(row?.attempts).toBe(3);
      expect(transports.get(h.printerId)?.opens).toBe(3);
      expect(transports.get(h.printerId)?.writes).toHaveLength(1); // printed exactly once
      expect(h.acks.at(-1)?.status).toBe('completed');
      // attempt history shows the two connect errors
      const outcomes = h.engine.listAttempts('job-1').map((a) => a.outcome);
      expect(outcomes).toEqual(['connect_error', 'connect_error', 'completed']);
    } finally {
      h.dispose();
    }
  });

  it('fails terminally after maxAttempts exhausted, without writing any bytes', async () => {
    const transports = new FakeTransportRegistry(() => ({
      openError: new TransportError('connect_timeout', 'no answer'),
    }));
    const h = await makeHarness({ transports, limits: { maxAttempts: 2 } });
    try {
      h.engine.submit(makeJob(h.printerId));
      await drained();
      h.timers.shift()?.(); // retry 1 → fails
      await drained();
      expect(h.engine.getJob('job-1')?.status).toBe('failed');
      expect(h.engine.getJob('job-1')?.lastError).toContain('connect_timeout');
      expect(transports.get(h.printerId)?.writes).toHaveLength(0); // never wrote a byte
      expect(h.acks.at(-1)).toMatchObject({ status: 'failed', error: { code: 'connect_timeout' } });
      expect(h.timers).toHaveLength(0); // no further retries scheduled
    } finally {
      h.dispose();
    }
  });

  it('marks ambiguous (never retries) when a write fails mid-stream', async () => {
    const transports = new FakeTransportRegistry(() => ({
      failWriteNumber: 1,
      writeError: new TransportError('write_timeout', 'printer vanished mid-ticket'),
    }));
    const h = await makeHarness({ transports });
    try {
      h.engine.submit(makeJob(h.printerId, { copies: 2 }));
      await drained();
      const row = h.engine.getJob('job-1');
      expect(row?.status).toBe('ambiguous');
      expect(transports.get(h.printerId)?.writes).toHaveLength(0); // second copy never attempted
      expect(transports.get(h.printerId)?.opens).toBe(1); // no reconnect
      expect(h.acks.at(-1)).toMatchObject({
        status: 'ambiguous',
        error: { code: 'write_timeout' },
      });
      // ambiguous jobs are never auto-retried — flushing timers changes nothing
      h.timers.shift()?.();
      await drained();
      expect(h.engine.getJob('job-1')?.status).toBe('ambiguous');
      // attempt history records the ambiguous write
      const outcomes = h.engine.listAttempts('job-1').map((a) => a.outcome);
      expect(outcomes).toEqual(['write_ambiguous']);
    } finally {
      h.dispose();
    }
  });

  it('does not spin when store writes persistently fail: requeues go through the scheduler and are capped at 4', async () => {
    // Simulated persistent store failure: reads fine, every write throws.
    // The first engine error hits runJob's render-phase updateStatus('rendered'),
    // so the row stays durably 'accepted'.
    const h = await makeHarness({
      wrapStore: (base) => ({
        ...base,
        updateStatus: (): never => {
          throw new Error('simulated persistent write failure');
        },
      }),
    });
    try {
      h.engine.submit(makeJob(h.printerId));
      await drained();
      // Requeue #1 went through the scheduler — no synchronous microtask spin.
      expect(h.timers.length).toBe(1);
      expect(h.engine.getJob('job-1')?.status).toBe('accepted');
      // Counters 1..3 schedule a requeue each; the 4th gives up. Timers settle at 3.
      h.timers.shift()?.(); // requeue #2
      await drained();
      h.timers.shift()?.(); // requeue #3
      await drained();
      expect(h.timers).toHaveLength(1);
      h.timers.shift()?.(); // requeue #4 → cap reached, nothing scheduled
      await drained();
      expect(h.timers).toHaveLength(0); // engine stopped adding timers
      const row = h.engine.getJob('job-1');
      expect(row?.status).toBe('accepted'); // remains non-terminal, left for restart recovery
      expect(row !== null && !isTerminal(row.status)).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('requeue cap trips when the store fails persistently only AFTER render (incrementAttempts)', async () => {
    // Simulated persistent store failure that strikes after the render phase:
    // updateStatus works, incrementAttempts throws. Every pass reaches the
    // render-success point with NO durable write, so only the durable
    // 'sending' marker proves store writability — the reset there must not
    // fire, letting the cap trip after 4 consecutive engine-error requeues.
    const h = await makeHarness({
      wrapStore: (base) => ({
        ...base,
        incrementAttempts: (): never => {
          throw new Error('simulated persistent write failure');
        },
      }),
    });
    try {
      h.engine.submit(makeJob(h.printerId));
      await drained();
      // Render phase wrote nothing durable (row was already 'rendered'), yet the
      // engine error landed after render — requeue #1 went through the scheduler.
      expect(h.timers.length).toBe(1);
      expect(h.engine.getJob('job-1')?.status).toBe('rendered');
      // Counters 1..3 schedule a requeue each; the 4th gives up. Timers settle at 0.
      h.timers.shift()?.(); // requeue #2
      await drained();
      h.timers.shift()?.(); // requeue #3
      await drained();
      expect(h.timers).toHaveLength(1);
      h.timers.shift()?.(); // requeue #4 → cap reached, nothing scheduled
      await drained();
      expect(h.timers).toHaveLength(0); // engine stopped adding timers
      const row = h.engine.getJob('job-1');
      expect(row?.status).toBe('rendered'); // remains non-terminal, left for restart recovery
      expect(row !== null && !isTerminal(row.status)).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('retry timer survives a closed store without an unhandled error', async () => {
    let failFirst = 1; // first open fails → one retry timer pending
    const transports = new OpenScriptRegistry(() =>
      failFirst-- > 0 ? new TransportError('connect_refused', 'printer refused') : undefined,
    );
    const h = await makeHarness({ transports });
    h.engine.submit(makeJob(h.printerId));
    await drained();
    expect(h.timers.length).toBe(1);
    h.dispose(); // close the db out from under the pending retry
    // The guarded timer callback must not let the store error escape; the
    // flush itself returns normally (vitest fails the test on unhandled throws).
    expect(() => h.timers.shift()?.()).not.toThrow();
    await drained();
  });

  it('intake rejects a schema-valid doc over the 32 KiB serialized cap before render', async () => {
    // Schema-valid doc (200 lines ≤ max, each ≤ byte caps) whose JSON exceeds
    // PAYLOAD_MAX_BYTES (32 KiB). The engine's intake size cap (same constant,
    // same serialized JSON render.ts measures) rejects it up front with
    // invalid_doc — payload_too_large can no longer be reached THROUGH the
    // engine; render's guard remains as defense-in-depth for direct renderDoc
    // callers (covered by render-core/render-fuzz).
    const payload = makeDoc({
      lines: Array.from({ length: 200 }, (_, i) => ({
        text: `${String(i).padStart(3, '0')}-`.padEnd(320, 'x'),
        note: 'n'.padEnd(120, 'y'),
        qty: 1,
        unit_price: 1,
      })),
    });
    const h = await makeHarness();
    try {
      const ack = h.engine.submit(makeJob(h.printerId, { payload }));
      expect(ack.status).toBe('rejected');
      expect(ack.error?.code).toBe('invalid_doc');
      expect(ack.error?.message).toBe('payload exceeds the 32 KiB cap');
      await drained();
      expect(h.engine.getJob('job-1')).toBeNull(); // never persisted
    } finally {
      h.dispose();
    }
  });
});
