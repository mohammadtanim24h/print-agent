import { describe, expect, it } from 'vitest';
import { renderDoc } from '../src/main/render/render';
import { decodeEscpos, decodeLines, decodeLineWidths } from './helpers/escpos-decode';
import { makeDoc, makeRenderProfile } from './helpers/render';

function texts(bytes: Uint8Array): string[] {
  return decodeEscpos(bytes)
    .filter((e) => e.kind === 'text')
    .map((e) => (e as { text: string }).text);
}

describe('kitchen ticket template', () => {
  it('renders the title double-size and the order ref double-height', () => {
    const doc = makeDoc({
      meta: { title: 'KITCHEN', order_ref: 'ORD-77', created_at: '2026-10-22T10:00:00.000Z', order_time: '22 Oct 2026, 4:00 PM' },
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const titleIdx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text === 'KITCHEN',
    );
    expect(events.slice(0, titleIdx)).toContainEqual({
      kind: 'size',
      doubleWidth: true,
      doubleHeight: true,
    });
    const refIdx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text === 'ORD-77',
    );
    expect(events.slice(0, refIdx)).toContainEqual({
      kind: 'size',
      doubleWidth: false,
      doubleHeight: true,
    });
  });

  it('labels the order time (never a bare ISO string)', () => {
    const doc = makeDoc({
      meta: { title: 'KITCHEN', order_ref: 'ORD-77', created_at: '2026-10-22T16:09:29+00:00', order_time: '22 Oct 2026, 10:09 PM' },
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes).join('\n');
    // Labeled so staff know which clock it is (the ORDER time, not the
    // print time — delta tickets carry that in the footer).
    expect(t).toContain('Order:');
    // Human "d M Y, g:i A" shape, and never the raw ISO form.
    expect(t).toMatch(/Order: \d{2} \w{3} \d{4}, \d{1,2}:\d{2} [AP]M/);
    expect(t).not.toContain('2026-10-22T16');
  });

  it('renders meta.order_time verbatim when present (server = single source of truth)', () => {
    // The server pre-formats in the deployment timezone; the agent must
    // NOT re-convert — an "Order: 05 Jan 2026, 9:00 PM" fixture is
    // deliberately impossible for any device clock on Oct 22 to produce,
    // so verbatim rendering is the only way this passes.
    const doc = makeDoc({
      meta: {
        title: 'KITCHEN',
        order_ref: 'ORD-77',
        created_at: '2026-10-22T16:09:29+00:00',
        order_time: '05 Jan 2026, 9:00 PM',
      },
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(texts(r.bytes)).toContain('Order: 05 Jan 2026, 9:00 PM');
  });

  it('shows quantities prominently and item names, but never prices', () => {
    const doc = makeDoc({
      lines: [
        {
          text: 'Margherita Pizza',
          qty: 2,
          unit_price: 1200,
          note: 'no basil',
          emphasis: 'none',
          align: 'left',
        },
        { text: 'Sparkling Water', qty: 9999, unit_price: 300, emphasis: 'none', align: 'left' },
      ],
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes).join('\n');
    expect(t).toContain('2x');
    expect(t).toContain('9999x');
    expect(t).toContain('Margherita Pizza');
    // No line ends with a money amount (timestamps contain \d\d.\d\d mid-string).
    expect(texts(r.bytes).some((line) => /\d+\.\d\d$/.test(line))).toBe(false);
  });

  it('renders the qty token bold at NORMAL size (shared baseline with the name)', () => {
    // Mixed GS ! sizes on one ESC/POS line have a printer-dependent
    // baseline — double-height qty rode above the name. Bold keeps the
    // token prominent without changing the glyph height.
    const doc = makeDoc({
      lines: [{ text: 'Margherita Pizza', qty: 2, emphasis: 'none', align: 'left' }],
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const qtyIdx = events.findIndex((e) => e.kind === 'text' && (e as { text: string }).text.includes('2x'));
    expect(qtyIdx).toBeGreaterThan(0);
    // Same glyph height as the name: last size command before the qty is
    // normal (GS ! 0), never double-height.
    const sizeBefore = events
      .slice(0, qtyIdx)
      .filter((e) => e.kind === 'size')
      .at(-1);
    expect(sizeBefore).toEqual({ kind: 'size', doubleWidth: false, doubleHeight: false });
    // Still prominent: bold is on for the qty run.
    const boldBefore = events
      .slice(0, qtyIdx)
      .filter((e) => e.kind === 'bold')
      .at(-1);
    expect(boldBefore).toEqual({ kind: 'bold', on: true });
  });

  it('renders notes in bold with a * marker', () => {
    const doc = makeDoc({
      lines: [{ text: 'Coffee', qty: 1, note: 'extra hot', emphasis: 'none', align: 'left' }],
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const noteIdx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text.includes('extra hot'),
    );
    expect(noteIdx).toBeGreaterThan(0);
    const boldBefore = events
      .slice(0, noteIdx)
      .filter((e) => e.kind === 'bold')
      .at(-1);
    expect(boldBefore).toEqual({ kind: 'bold', on: true });
  });

  it('prints a full 255-char order note and 120-char item note without clipping', () => {
    // Regression (2026-12-20): the API saves order notes up to 255 chars and
    // item notes up to 120, but the wire capped line.text at 96 (ORDER NOTE
    // prefix + only 84 chars) and line.note at 64, so the builder clamped the
    // tail on paper. With the caps at 320/120 the renderer must print every
    // saved character (wrapped to paper width, never clipped).
    const spaced = (length: number, gap: number): string =>
      Array.from({ length }, (_, i) =>
        i % gap === gap - 1 ? ' ' : String.fromCharCode(97 + (i % 26)),
      ).join('');
    const orderNote = spaced(255, 10);
    const itemNote = spaced(120, 8);
    const doc = makeDoc({
      lines: [
        {
          text: `ORDER NOTE: ${orderNote}`,
          emphasis: 'bold',
          align: 'left',
        },
        {
          text: 'Coffee',
          qty: 1,
          note: itemNote,
          emphasis: 'none',
          align: 'left',
        },
      ],
    });
    const profile = makeRenderProfile({ charsPerLine: 42 });
    const r = renderDoc('kitchen_ticket', doc, profile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const flat = decodeLines(r.bytes).join('').replace(/ /g, '');
    expect(flat).toContain(orderNote.replace(/ /g, ''));
    expect(flat).toContain(itemNote.replace(/ /g, ''));
    expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(42);
  });

  it('bar/station tickets reuse the kitchen layout with the doc title', () => {
    const doc = makeDoc({
      meta: { title: 'BAR', order_ref: 'ORD-5', created_at: '2026-10-22T10:00:00.000Z', order_time: '22 Oct 2026, 4:00 PM' },
      lines: [{ text: 'Espresso', qty: 1, emphasis: 'none', align: 'left' }],
    });
    const r = renderDoc('bar_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (r.ok) expect(texts(r.bytes)).toContain('BAR');
  });

  it('skips QR/barcode with warnings and renders footer text only', () => {
    const doc = makeDoc({
      footer: { text_lines: ['Table 7'], qr_data: 'https://x', barcode_data: 'X1' },
      totals: [{ label: 'TOTAL', amount_minor: 100, emphasis: 'bold' }],
      payments: [{ method: 'CASH', amount_minor: 100 }],
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.warnings).toContain('qr_skipped_kitchen');
    expect(r.summary.warnings).toContain('barcode_skipped_kitchen');
    expect(r.summary.features.qr).toBe(false);
    expect(texts(r.bytes)).toContain('Table 7');
    // totals/payments are not part of a kitchen ticket
    expect(texts(r.bytes).join('\n')).not.toContain('TOTAL');
    expect(decodeEscpos(r.bytes).some((e) => e.kind === 'qr')).toBe(false);
  });

  it('partial-cuts by default', () => {
    const r = renderDoc('kitchen_ticket', makeDoc(), makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.cut).toBe('partial');
    expect(decodeEscpos(r.bytes)).toContainEqual({ kind: 'cut', full: false });
  });

  it('terminates the qty line when the item name sanitizes to empty (no glue)', () => {
    const doc = makeDoc({
      lines: [
        { text: '\x01', qty: 2, emphasis: 'none', align: 'left' },
        { text: 'Next Item', qty: 1, emphasis: 'none', align: 'left' },
      ],
    });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = decodeLines(r.bytes);
    expect(lines.some((l) => l.includes('Next Item'))).toBe(true);
    // Pre-fix, the empty name left "2x " unterminated and the next item
    // glued onto it as one physical line.
    expect(lines.some((l) => l.includes('2x') && l.includes('Next'))).toBe(false);
  });

  it('still honors text_not_encodable for non-ASCII text (native codepage path, qty line)', () => {
    const doc = makeDoc({ lines: [{ text: 'প্রিন্ট', qty: 1, emphasis: 'none', align: 'left' }] });
    const r = renderDoc('kitchen_ticket', doc, makeRenderProfile());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('text_not_encodable');
  });
});
