import { describe, expect, it } from 'vitest';
import { renderDoc } from '../src/main/render/render';
import { decodeEscpos, decodeLineWidths, decodeLines } from './helpers/escpos-decode';
import { makeDoc, makeRenderProfile } from './helpers/render';

function texts(bytes: Uint8Array): string[] {
  return decodeEscpos(bytes)
    .filter((e) => e.kind === 'text')
    .map((e) => (e as { text: string }).text);
}

describe('customer receipt template', () => {
  it('centers the header, address and tax id', () => {
    const doc = makeDoc({
      header: { restaurant_name: 'Test Cafe', address_lines: ['12 Main St'], tax_id: 'TIN-9' },
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const nameIdx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text === 'Test Cafe',
    );
    const alignBefore = events
      .slice(0, nameIdx)
      .filter((e) => e.kind === 'align')
      .at(-1);
    expect(alignBefore).toEqual({ kind: 'align', value: 1 });
    expect(texts(r.bytes)).toContain('12 Main St');
    expect(texts(r.bytes)).toContain('Tax ID: TIN-9');
  });

  it('renders Tel: centered between the address and tax id lines', () => {
    const doc = makeDoc({
      header: {
        restaurant_name: 'Test Cafe',
        address_lines: ['12 Main St'],
        phone: '+880 1712-345678',
        tax_id: 'TIN-9',
      },
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const t = texts(r.bytes);
    expect(t).toContain('Tel: +880 1712-345678');
    // Tel line sits after the address and before the tax id.
    const addrIdx = t.findIndex((x) => x === '12 Main St');
    const telIdx = t.findIndex((x) => x.startsWith('Tel:'));
    const taxIdx = t.findIndex((x) => x.startsWith('Tax ID:'));
    expect(telIdx).toBeGreaterThan(addrIdx);
    expect(taxIdx).toBeGreaterThan(telIdx);
    // Centered (ESC a 1), no emphasis.
    const telEvIdx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text.startsWith('Tel:'),
    );
    const alignBefore = events
      .slice(0, telEvIdx)
      .filter((e) => e.kind === 'align')
      .at(-1);
    expect(alignBefore).toEqual({ kind: 'align', value: 1 });
    const boldBefore = events
      .slice(0, telEvIdx)
      .filter((e) => e.kind === 'bold')
      .at(-1);
    expect(boldBefore).toEqual({ kind: 'bold', on: false });
  });

  it('omits the Tel: line when header.phone is absent', () => {
    const r = renderDoc('customer_receipt', makeDoc(), makeRenderProfile());
    expect(r.ok).toBe(true);
    if (r.ok) expect(texts(r.bytes).some((x) => x.startsWith('Tel:'))).toBe(false);
  });

  it('warns when a logo is requested but no asset store exists', () => {
    const doc = makeDoc({
      header: {
        restaurant_name: 'T',
        address_lines: [],
        logo_asset_id: '018f0000-0000-7000-8000-000000000009',
      },
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.summary.warnings).toContain('logo_skipped_no_asset_store');
  });

  it('renders the meta block with order bold and the order time verbatim', () => {
    const doc = makeDoc({
      meta: {
        title: 'RECEIPT',
        order_ref: 'ORD-9',
        created_at: '2026-10-22T10:00:00.000Z',
        order_time: '22 Oct 2026, 4:00 PM',
        table: 'T7',
        server_name: 'Ana',
      },
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes).join('\n');
    expect(t).toContain('Order: ORD-9');
    expect(t).toContain('Table: T7');
    expect(t).toContain('Server: Ana');
    // meta.order_time rendered verbatim — never the raw ISO instant.
    expect(t).toContain('22 Oct 2026, 4:00 PM');
    expect(t).not.toContain('2026-10-22 10:00:00');
  });

  it('prints the extended line total, with the unit price on a sub-line', () => {
    const r = renderDoc('customer_receipt', makeDoc(), makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rendered = texts(r.bytes);
    const line = rendered.find((t) => t.includes('Coffee'));
    if (line === undefined) throw new Error('expected a Coffee line');
    expect(line).toContain('2 x Coffee');
    expect(line.trimEnd().endsWith('24.00')).toBe(true); // 2 × 12.00, not 12.00
    expect(rendered.some((t) => t.includes('@ 12.00 each'))).toBe(true);
  });

  it('wraps long item names onto continuation lines', () => {
    const doc = makeDoc({
      lines: [
        {
          text: 'Iced Caramel Macchiato With Extra Shot And Oat Milk',
          qty: 1,
          unit_price: 650,
          emphasis: 'none',
          align: 'left',
        },
      ],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes);
    expect(t.some((x) => x.includes('Iced'))).toBe(true);
    expect(t.some((x) => x.includes('Macchiato'))).toBe(true);
    expect(t.some((x) => x.includes('6.50'))).toBe(true);
  });

  it('renders notes indented two spaces under their line', () => {
    const doc = makeDoc({
      lines: [{ text: 'Coffee', qty: 1, note: 'extra hot', emphasis: 'none', align: 'left' }],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(texts(r.bytes)).toContain('  extra hot');
  });

  it('renders discounts as negative amounts', () => {
    const doc = makeDoc({
      totals: [
        { label: 'SUBTOTAL', amount_minor: 2400, emphasis: 'none' },
        { label: 'DISCOUNT', amount_minor: -500, emphasis: 'none' },
        { label: 'TOTAL', amount_minor: 1900, emphasis: 'bold' },
      ],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes).join('\n');
    expect(t).toContain('-5.00');
    expect(t).toContain('19.00');
  });

  it('renders a QTY/ITEM/AMOUNT(BDT) header once; rows and totals stay bare', () => {
    // Currency moved into the table header (2026-12-03): the doc-wide code
    // comes from the first totals entry carrying `currency` and appears
    // exactly once; item rows and totals render bare amounts.
    const doc = makeDoc({
      lines: [
        { text: 'Margherita Pizza', qty: 2, unit_price: 25000, emphasis: 'none', align: 'left' },
        { text: 'Sparkling Water', qty: 1, unit_price: 300, emphasis: 'none', align: 'left' },
      ],
      totals: [{ label: 'TOTAL', amount_minor: 50300, currency: 'BDT', emphasis: 'bold' }],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rendered = texts(r.bytes);
    const header = rendered.find((t) => t.includes('AMOUNT(BDT)'));
    if (header === undefined) throw new Error('expected an AMOUNT(BDT) header');
    expect(header.includes('QTY')).toBe(true);
    expect(header.includes('ITEM')).toBe(true);
    expect(rendered.filter((t) => t.includes('BDT')).length).toBe(1); // header only
    const priceLine = rendered.find((t) => t.includes('Margherita'));
    if (priceLine === undefined) throw new Error('expected an item row');
    expect(priceLine.trimEnd().endsWith('500.00')).toBe(true); // 2 × 250.00
    expect(rendered.some((t) => t.includes('@ 250.00 each'))).toBe(true);
    // qty 1 rows get no unit-price sub-line.
    expect(rendered.filter((t) => t.includes('@ ')).length).toBe(1);
    const totalLine = rendered.find((t) => t.includes('503.00'));
    if (totalLine === undefined) throw new Error('expected a totals line');
    expect(totalLine.trimEnd().endsWith('503.00')).toBe(true);

    // No totals currency → bare "AMOUNT" header.
    const without = makeDoc({
      lines: [
        { text: 'Margherita Pizza', qty: 2, unit_price: 25000, emphasis: 'none', align: 'left' },
      ],
    });
    const r2 = renderDoc('customer_receipt', without, makeRenderProfile());
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      const header2 = texts(r2.bytes).find((t) => t.includes('AMOUNT'));
      if (header2 === undefined) throw new Error('expected a bare AMOUNT header');
      expect(header2.includes('AMOUNT(')).toBe(false);
    }
  });

  it('right-aligns qty numbers and amounts into table columns across rows', () => {
    const doc = makeDoc({
      lines: [
        { text: 'Tea', qty: 1, unit_price: 300, emphasis: 'none', align: 'left' },
        {
          text: 'Family Feast Platter',
          qty: 12,
          unit_price: 125000,
          emphasis: 'none',
          align: 'left',
        },
      ],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rendered = texts(r.bytes);
    const tea = rendered.find((t) => t.includes('Tea'));
    const feast = rendered.find((t) => t.includes('Family Feast'));
    if (tea === undefined || feast === undefined) throw new Error('expected both rows');
    // Amounts share a right-aligned column; qty numbers share theirs.
    expect(tea.trimEnd().endsWith('3.00')).toBe(true);
    expect(feast.trimEnd().endsWith('15,000.00')).toBe(true); // 12 × 1,250.00
    expect(tea.indexOf('Tea')).toBe(feast.indexOf('Family'));
    // Only the multi-qty row carries the unit-price sub-line.
    expect(rendered.some((t) => t.includes('@ 1,250.00 each'))).toBe(true);
    expect(rendered.filter((t) => t.includes('@ ')).length).toBe(1);
  });

  it('line amounts sum to the printed subtotal (qty × unit price)', () => {
    const doc = makeDoc({
      lines: [
        { text: 'Thai Green Curry', qty: 5, unit_price: 1250, emphasis: 'none', align: 'left' },
        { text: 'Iced Tea', qty: 2, unit_price: 300, emphasis: 'none', align: 'left' },
      ],
      totals: [
        { label: 'Subtotal', amount_minor: 6850, emphasis: 'none' },
        { label: 'Total', amount_minor: 6850, emphasis: 'bold' },
      ],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rendered = texts(r.bytes);
    const curry = rendered.find((t) => t.includes('Thai Green Curry'));
    if (curry === undefined) throw new Error('expected the curry row');
    // 5 × 12.50 = 62.50, matching the subtotal below it.
    expect(curry.trimEnd().endsWith('62.50')).toBe(true);
    expect(rendered.some((t) => t.includes('@ 12.50 each'))).toBe(true);
    const subtotal = rendered.find((t) => t.includes('Subtotal'));
    if (subtotal === undefined) throw new Error('expected a subtotal row');
    expect(subtotal.trimEnd().endsWith('68.50')).toBe(true); // 62.50 + 2 × 3.00
  });

  it('wraps a long label under its right column onto continuation lines', () => {
    // 50-char ASCII label + right column: the left column wraps within
    // its shrunk budget (splitTwoColumns) instead of overflowing 48.
    const label = 'TOTAL INCL. VAT AND SERVICE CHARGE (VAT-INCLUSIVE)'.slice(0, 50);
    const doc = makeDoc({
      totals: [{ label, amount_minor: 125000, emphasis: 'bold' }],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(texts(r.bytes).some((t) => t.endsWith('1,250.00'))).toBe(true);
    expect(texts(r.bytes).every((t) => t.length <= makeRenderProfile().charsPerLine)).toBe(true);
  });

  it('bolds totals marked bold (ESC E 1 precedes the total text)', () => {
    const r = renderDoc('customer_receipt', makeDoc(), makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const totalIdx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text.includes('TOTAL'),
    );
    const boldBefore = events
      .slice(0, totalIdx)
      .filter((e) => e.kind === 'bold')
      .at(-1);
    expect(boldBefore).toEqual({ kind: 'bold', on: true });
  });

  it('renders payments and change', () => {
    const doc = makeDoc({ payments: [{ method: 'CASH', amount_minor: 5000, change_minor: 2600 }] });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes).join('\n');
    expect(t).toContain('CASH');
    expect(t).toContain('50.00');
    expect(t).toContain('Change');
    expect(t).toContain('26.00');
  });

  it('emits a QR when present and supported, with the data intact', () => {
    const doc = makeDoc({
      footer: { text_lines: ['Thank you!'], qr_data: 'https://saas.example/r/ORD-1001' },
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    expect(
      events
        .filter((e) => e.kind === 'qr')
        .map((e) => (e as { data: string }).data)
        .join(''),
    ).toContain('https://saas.example/r/ORD-1001');
    expect(r.summary.features.qr).toBe(true);
    expect(texts(r.bytes)).toContain('Thank you!');
  });

  it('skips the QR with a warning when unsupported', () => {
    const doc = makeDoc({ footer: { text_lines: [], qr_data: 'https://x' } });
    const profile = makeRenderProfile({
      capabilities: { cut: true, qrCode: false, barcode128: true },
    });
    const r = renderDoc('customer_receipt', doc, profile);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.summary.warnings).toContain('qr_skipped_unsupported');
      expect(r.summary.features.qr).toBe(false);
      // No GS ( k (QR) sequence emitted; other GS commands (GS ! emphasis,
      // GS V cut) are part of the normal baseline stream.
      expect(Buffer.from(r.bytes).indexOf(Buffer.from([0x1d, 0x28, 0x6b]))).toBe(-1);
    }
  });

  it('skips non-ASCII QR data with a warning (library GS ( k length is UTF-16-based)', () => {
    const doc = makeDoc({ footer: { text_lines: [], qr_data: 'প্রিন্ট-পে-' + 'x'.repeat(40) } });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.summary.warnings).toContain('qr_skipped_invalid');
      expect(r.summary.features.qr).toBe(false);
      expect(Buffer.from(r.bytes).indexOf(Buffer.from([0x1d, 0x28, 0x6b]))).toBe(-1);
    }
  });

  it('round-trips ASCII QR data intact through the decoder', () => {
    const url = 'https://saas.example/r/ORD-1001?src=receipt';
    const doc = makeDoc({ footer: { text_lines: [], qr_data: url } });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const qrData = decodeEscpos(r.bytes)
      .filter((e) => e.kind === 'qr')
      .map((e) => (e as { data: string }).data)
      .join('');
    expect(qrData).toBe(url);
  });

  it('emits a CODE128 barcode when present and supported', () => {
    const doc = makeDoc({ footer: { text_lines: [], barcode_data: 'ORD-1001-X' } });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Buffer.from(r.bytes).toString('latin1')).toContain('ORD-1001-X');
    expect(r.summary.features.barcode).toBe(true);
  });

  it('partial-cuts by default after feeding, and honors full/none', () => {
    const partial = renderDoc('customer_receipt', makeDoc(), makeRenderProfile());
    expect(partial.ok && partial.summary.cut === 'partial').toBe(true);
    if (partial.ok)
      expect(decodeEscpos(partial.bytes)).toContainEqual({ kind: 'cut', full: false });

    const full = renderDoc(
      'customer_receipt',
      makeDoc({ station_hints: { cut: 'full' } }),
      makeRenderProfile(),
    );
    if (full.ok) expect(decodeEscpos(full.bytes)).toContainEqual({ kind: 'cut', full: true });

    const none = renderDoc(
      'customer_receipt',
      makeDoc({ station_hints: { cut: 'none' } }),
      makeRenderProfile(),
    );
    if (none.ok) {
      expect(none.summary.cut).toBe('none');
      expect(decodeEscpos(none.bytes).some((e) => e.kind === 'cut')).toBe(false);
    }

    // No cutter hardware: skip with a warning
    const noCutter = renderDoc(
      'customer_receipt',
      makeDoc(),
      makeRenderProfile({ capabilities: { cut: false, qrCode: true, barcode128: true } }),
    );
    if (noCutter.ok) expect(noCutter.summary.warnings).toContain('cut_skipped_unsupported');
  });

  it('feeds at least 3 lines before the cut (safe-cut)', () => {
    const r = renderDoc('customer_receipt', makeDoc(), makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const cutIdx = events.findIndex((e) => e.kind === 'cut');
    const lfsBefore = events.slice(0, cutIdx).filter((e) => e.kind === 'lf').length;
    const feedsBefore = events
      .slice(0, cutIdx)
      .filter((e) => e.kind === 'feed')
      .reduce((s, f) => s + (f as { n: number }).n, 0);
    expect(lfsBefore + feedsBefore).toBeGreaterThanOrEqual(3);
  });

  it('omits missing optional values cleanly (no prices, no totals block)', () => {
    const doc = makeDoc({
      lines: [{ text: 'Coffee', emphasis: 'none', align: 'left' }],
      totals: [],
      payments: [],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = texts(r.bytes).join('\n');
    expect(t).toContain('Coffee');
    // No money anywhere: amounts always appear as the trailing token of a
    // line. (A bare /\d+\.\d\d/ scan would false-positive on the mandated
    // RFC 3339 timestamp — e.g. "10:00:00.000Z".)
    expect(t.split('\n').some((l) => /\d+\.\d\d$/.test(l))).toBe(false);
  });

  it('maps double_height emphasis through GS !', () => {
    const doc = makeDoc({
      lines: [{ text: 'HEADER ITEM', emphasis: 'double_height', align: 'left' }],
    });
    const r = renderDoc('customer_receipt', doc, makeRenderProfile());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    const idx = events.findIndex(
      (e) => e.kind === 'text' && (e as { text: string }).text.includes('HEADER ITEM'),
    );
    expect(events.slice(0, idx)).toContainEqual({
      kind: 'size',
      doubleWidth: false,
      doubleHeight: true,
    });
  });
});

describe('receipt width safety (nothing is clipped at the paper edge)', () => {
  const narrow = () =>
    makeRenderProfile({ paperWidthMm: 58, printableDots: 384, charsPerLine: 32 });

  it('wraps a long restaurant address instead of clipping it', () => {
    // Regression: address_lines used to be written verbatim, so a 58mm
    // printer clipped the tail of the address at the paper edge.
    const address = '12/A Very Long Street Name, Level 4, Dhaka 1212';
    const doc = makeDoc({
      header: { restaurant_name: 'Test Cafe', address_lines: [address] },
    });
    const r = renderDoc('customer_receipt', doc, narrow());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = decodeLines(r.bytes);
    // Every word survives — it is wrapped, not truncated.
    for (const word of address.split(' ')) {
      expect(lines.some((l) => l.includes(word))).toBe(true);
    }
    expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(32);
  });

  it('wraps long tax id, meta and footer fields on 58mm paper', () => {
    const doc = makeDoc({
      header: {
        restaurant_name: 'Test Cafe',
        address_lines: [],
        phone: '+880 1712-345678 ext 90',
        tax_id: 'TIN-1234567890123456789012345',
      },
      meta: {
        title: 'RECEIPT',
        order_ref: 'ORD-2026-10-22-000184',
        created_at: '2026-10-22T10:00:00.000Z',
        order_time: 'Wednesday, 22 October 2026, 4:00 PM (GMT+6, Dhaka)',
        table: 'T9 window seat',
        server_name: 'Mohammad Tanim Hossain Ahmed',
      },
      footer: {
        text_lines: ['Thank you for dining with us! Please keep this receipt for your records.'],
      },
    });
    const r = renderDoc('customer_receipt', doc, narrow());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = decodeLines(r.bytes);
    const t = lines.join('\n');
    for (const token of [
      'ext',
      '90',
      'TIN-1234',
      'ORD-2026-10-22-000184',
      'GMT+6,',
      'Dhaka)',
      'window',
      'seat',
      'Ahmed',
      'records.',
    ]) {
      expect(t).toContain(token);
    }
    expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(32);
  });

  it('keeps every line of a maximal receipt inside the printable columns', () => {
    const doc = makeDoc({
      header: {
        restaurant_name: 'The Extremely Long Bangladeshi Restaurant Name Company Limited',
        address_lines: [
          'House 12/A, Road 7, Gulshan-2, Dhaka 1212',
          'Level 4, Grand Shopping Complex, Dhaka',
        ],
        phone: '+880 1712-345678',
        tax_id: 'TIN-1234567890123456789012345',
      },
      meta: {
        title: 'RECEIPT',
        order_ref: 'ORD-2026-10-22-000184',
        created_at: '2026-10-22T10:00:00.000Z',
        order_time: 'Wednesday, 22 October 2026, 4:00 PM (GMT+6, Dhaka)',
        table: 'T9 window seat',
        server_name: 'Mohammad Tanim Hossain Ahmed',
      },
      lines: [
        {
          text: 'Iced Caramel Macchiato With Extra Shot And Oat Milk',
          qty: 12,
          unit_price: 65000,
          note: 'extra hot, no sugar, oat milk, double shot, separate cups',
          emphasis: 'none',
          align: 'left',
        },
        { text: 'Sparkling Water', qty: 1, unit_price: 300, emphasis: 'bold', align: 'left' },
        { text: 'Nothing Else', emphasis: 'none', align: 'center' },
      ],
      totals: [
        {
          label: 'SUBTOTAL INCLUDING VAT AND SERVICE CHARGE',
          amount_minor: 780300,
          emphasis: 'none',
        },
        { label: 'TOTAL', amount_minor: 780300, currency: 'BDT', emphasis: 'bold' },
      ],
      payments: [{ method: 'CASH ON DELIVERY', amount_minor: 1000000, change_minor: 219700 }],
      footer: {
        text_lines: ['Thank you for dining with us! Please keep this receipt for your records.'],
      },
    });
    for (const charsPerLine of [16, 32, 48]) {
      const profile = makeRenderProfile({
        paperWidthMm: charsPerLine === 48 ? 80 : 58,
        printableDots: charsPerLine === 48 ? 576 : 384,
        charsPerLine,
      });
      const r = renderDoc('customer_receipt', doc, profile);
      expect(
        r.ok,
        r.ok ? `profile ${String(charsPerLine)}` : `${r.error.code}: ${r.error.message}`,
      ).toBe(true);
      if (!r.ok) continue;
      const widths = decodeLineWidths(r.bytes);
      expect(Math.max(...widths), `profile ${String(charsPerLine)}`).toBeLessThanOrEqual(
        charsPerLine,
      );
      // All content still printed somewhere — wrapping never drops text.
      const t = decodeLines(r.bytes).join('\n');
      for (const token of ['Company', 'Limited', 'Dhaka', '1212', 'TIN-1234', 'GMT+6,', 'Ahmed']) {
        expect(t, `profile ${String(charsPerLine)}`).toContain(token);
      }
      expect(t).toContain('separate');
      expect(t).toContain('CASH');
      expect(t).toContain('DELIV');
      expect(t).toContain('records.');
    }
  });

  it('prints a long restaurant name in full instead of clamping it', () => {
    // Regression: the doc-model cap was 64 bytes and the server clamped the
    // name to it, so "… (Mirpur Branch)" printed as "… (Mirpur Bra". The
    // name is now allowed up to 100 bytes (the dashboard's own limit) and
    // wraps on paper instead of losing its tail.
    const name = 'The Cafe Rio Ltd. (Mirpur Branch) The Cafe Rio Ltd. (Mirpur Branch)';
    const doc = makeDoc({
      header: { restaurant_name: name, address_lines: ['12 Main St'] },
    });
    const profile = makeRenderProfile({
      paperWidthMm: 80,
      printableDots: 576,
      charsPerLine: 48,
    });
    const r = renderDoc('customer_receipt', doc, profile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Every word survives, in order — wrapping only.
    const text = decodeLines(r.bytes).join(' ');
    expect(text).toContain('The Cafe Rio Ltd. (Mirpur Branch) The');
    expect(text).toContain('Cafe Rio Ltd. (Mirpur Branch)');
    expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(48);
  });

  it('prints a server-wrapped long address intact on 80mm paper', () => {
    // The API payload builder splits a 150-char restaurant address into
    // <=48-byte lines (address_lines, contract §2). The renderer must print
    // each of them whole and in order — the pre-fix bug was upstream, and
    // this pins the receiving end of the same address.
    const addressLines = [
      'Prince Bazar Building, Sultan Mansion, (7th',
      'Floor) Holding. 3, Begum Rokeya Avenue, Pallabi',
      'Bus Stand Mirpur 12 (Metro Rail 170 No. Pillar,',
      'Dhaka 1216',
    ];
    const doc = makeDoc({
      header: {
        restaurant_name: 'The Cafe Rio Ltd. (Mirpur Branch)',
        address_lines: addressLines,
      },
    });
    const profile = makeRenderProfile({
      paperWidthMm: 80,
      printableDots: 576,
      charsPerLine: 48,
    });
    const r = renderDoc('customer_receipt', doc, profile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = decodeLines(r.bytes).map((l) => l.trim());
    for (const addressLine of addressLines) {
      expect(lines, addressLine).toContain(addressLine);
    }
    expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(48);
  });

  it('budgets double-width item rows against the halved column count', () => {
    const doc = makeDoc({
      lines: [
        {
          text: 'Iced Caramel Macchiato With Extra Shot And Oat Milk',
          qty: 1,
          unit_price: 650,
          emphasis: 'double_width',
          align: 'left',
        },
      ],
    });
    for (const charsPerLine of [16, 32, 48]) {
      const profile = makeRenderProfile({ charsPerLine });
      const r = renderDoc('customer_receipt', doc, profile);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(charsPerLine);
    }
  });

  it('stacks the item-table header labels when they cannot share a line', () => {
    const doc = makeDoc({
      lines: [{ text: 'Tea', qty: 1, unit_price: 300, emphasis: 'none', align: 'left' }],
      totals: [{ label: 'TOTAL', amount_minor: 300, currency: 'BDT', emphasis: 'bold' }],
    });
    const profile = makeRenderProfile({
      paperWidthMm: 58,
      printableDots: 384,
      charsPerLine: 16,
    });
    const r = renderDoc('customer_receipt', doc, profile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lines = decodeLines(r.bytes);
    expect(lines).toContain('QTY ITEM');
    expect(lines.some((l) => l.trim() === 'AMOUNT(BDT)')).toBe(true);
    expect(Math.max(...decodeLineWidths(r.bytes))).toBeLessThanOrEqual(16);
  });
});
