import { describe, expect, it } from 'vitest';
import {
  createCanvasRasterizer,
  packMonoToGsV0,
  type RasterBitmap,
} from '../src/main/render/raster';
import { renderDoc } from '../src/main/render/render';
import { resolve } from 'node:path';
import { decodeEscpos } from './helpers/escpos-decode';
import { makeDoc, makeRenderProfile } from './helpers/render';

const FONT = resolve(__dirname, '../assets/fonts/NotoSansBengali-Regular.ttf');
const FONTS = [
  'NotoSansBengali-Regular.ttf',
  'NotoSansArabic-Regular.ttf',
  'NotoSansJP-Regular.ttf',
].map((f) => resolve(__dirname, '../assets/fonts', f));

/** Narrow `T | null` after a not-null expectation (lint: no non-null assertions). */
function must<T>(value: T | null): T {
  if (value === null) throw new Error('unexpected null');
  return value;
}

function rowBytesOf(bmp: RasterBitmap): number {
  return Math.ceil(bmp.width / 8);
}

function isRowBlank(bmp: RasterBitmap, y: number): boolean {
  const rowBytes = rowBytesOf(bmp);
  const start = y * rowBytes;
  return bmp.data.slice(start, start + rowBytes).every((b) => b === 0);
}

/** First x column containing any printed dot (width when blank). */
function leftmostInkColumn(bmp: RasterBitmap): number {
  const rowBytes = rowBytesOf(bmp);
  for (let x = 0; x < bmp.width; x++) {
    for (let y = 0; y < bmp.height; y++) {
      const byte = bmp.data[y * rowBytes + (x >> 3)] ?? 0;
      if ((byte & (0x80 >> (x & 7))) !== 0) return x;
    }
  }
  return bmp.width;
}

function countBits(bmp: RasterBitmap): number {
  let n = 0;
  for (const b of bmp.data) {
    let v = b;
    while (v !== 0) {
      n += v & 1;
      v >>= 1;
    }
  }
  return n;
}

describe('createCanvasRasterizer', () => {
  it('loads the bundled OFL font and rasterizes ASCII', () => {
    const r = createCanvasRasterizer([FONT]);
    expect(r).not.toBeNull();
    const bmp = must(r).rasterize('TOTAL 12.00', 576);
    expect(bmp.width).toBeLessThanOrEqual(576);
    expect(bmp.data.length).toBe(Math.ceil(bmp.width / 8) * bmp.height);
    expect(bmp.data.some((b) => b !== 0)).toBe(true); // non-blank
  });

  it('rasterizes Bangla text non-blank and within the dot budget', () => {
    const r = must(createCanvasRasterizer([FONT]));
    const bmp = r.rasterize('প্রিন্ট এজেন্ট রসিদ', 576);
    expect(bmp.width).toBeLessThanOrEqual(576);
    expect(bmp.data.some((b) => b !== 0)).toBe(true);
  });

  it('rasterizes Arabic and Japanese via the bundled Noto fonts (RECEIPT_LOCALE fleet)', () => {
    const r = must(createCanvasRasterizer(FONTS));
    for (const text of ['المجموع الكلي 1,250.00', '合計 1,250']) {
      const bmp = r.rasterize(text, 576);
      expect(bmp.width).toBeLessThanOrEqual(576);
      expect(bmp.data.some((b) => b !== 0), text).toBe(true); // no tofu-only output
    }
  });

  it('is deterministic for identical input', () => {
    const r = must(createCanvasRasterizer([FONT]));
    expect(r.rasterize('Coffee x2', 576)).toEqual(r.rasterize('Coffee x2', 576));
  });

  it('shrinks oversized text to fit the dot width', () => {
    const r = must(createCanvasRasterizer([FONT]));
    const long = 'W'.repeat(96);
    const bmp = r.rasterize(long, 576);
    expect(bmp.width).toBeLessThanOrEqual(576);
    expect(bmp.data.some((b) => b !== 0)).toBe(true);
  });

  it('returns null when a font path is unusable (caller decides policy)', () => {
    expect(createCanvasRasterizer(['Z:/definitely/not/a/font.ttf'])).toBeNull();
  });

  it('keeps Bangla matras and descenders inside the bitmap (no top/bottom clipping)', () => {
    // Regression for the old ceil(fontPx * 1.45) line-height sizing: ink
    // touched both bitmap edges and clipped. reph (র্) rises above the
    // cap line, ী/ূ matras hang tall/below, য/ঞ carry descenders — the
    // ink-bounds sizing must leave the first and last rows blank.
    const r = must(createCanvasRasterizer([FONT]));
    const text = 'র্ক্ষ ঈূ যূ ঞ্ঞ প্রৌ';
    const bmp = r.rasterize(text, 576);
    expect(bmp.data.some((b) => b !== 0)).toBe(true);
    expect(isRowBlank(bmp, 0), 'top padding row must be blank').toBe(true);
    expect(isRowBlank(bmp, bmp.height - 1), 'bottom padding row must be blank').toBe(true);
  });

  it('honors alignment: left < center < right ink origin at the same maxWidth', () => {
    const r = must(createCanvasRasterizer([FONT]));
    const text = 'রসিদ মেজাজ';
    const left = r.rasterize(text, 576, undefined, 'left');
    const center = r.rasterize(text, 576, undefined, 'center');
    const right = r.rasterize(text, 576, undefined, 'right');
    for (const [name, bmp] of [
      ['left', left],
      ['center', center],
      ['right', right],
    ] as const) {
      expect(bmp.width, name).toBeLessThanOrEqual(576);
      expect(bmp.data.some((b) => b !== 0), name).toBe(true);
    }
    expect(leftmostInkColumn(center)).toBeGreaterThan(leftmostInkColumn(left));
    expect(leftmostInkColumn(right)).toBeGreaterThan(leftmostInkColumn(center));
  });

  it('synthetic bold prints heavier strokes under bold emphasis (deterministic)', () => {
    const r = must(createCanvasRasterizer([FONT]));
    const text = 'চা ২ কাপ';
    const regular = r.rasterize(text, 576, undefined, 'left', 'none');
    expect(regular).toEqual(r.rasterize(text, 576, undefined, 'left', 'none'));
    const bold = r.rasterize(text, 576, undefined, 'left', 'bold');
    expect(countBits(bold)).toBeGreaterThan(countBits(regular));
  });
});

describe('packMonoToGsV0', () => {
  it('emits the GS v 0 header with row-bytes and height', () => {
    const buf = packMonoToGsV0({ width: 576, height: 300, data: new Uint8Array(72 * 300) });
    expect([...buf.slice(0, 8)]).toEqual([0x1d, 0x76, 0x30, 0x00, 72, 0, 300 & 0xff, 300 >> 8]);
    expect(buf.length).toBe(8 + 72 * 300);
  });
});

describe('raster fallback end-to-end', () => {
  const rasterProfile = {
    ...makeRenderProfile(),
    rasterFallback: { enabled: true, fontPaths: [FONT] },
  };

  it('renders a Bangla receipt name as a GS v 0 image when enabled', () => {
    const doc = makeDoc({ header: { restaurant_name: 'প্রিন্ট ক্যাফে', address_lines: [] } });
    const r = renderDoc('customer_receipt', doc, rasterProfile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.rasterizedLines).toBeGreaterThanOrEqual(1);
    const events = decodeEscpos(r.bytes);
    const images = events.filter((e) => e.kind === 'image');
    expect(images.length).toBeGreaterThanOrEqual(1);
    expect(images.every((e) => (e as { dataBytes: number }).dataBytes > 0)).toBe(true);
  });

  it('fails with text_not_encodable when enabled but the font is unusable', () => {
    const doc = makeDoc({ header: { restaurant_name: 'প্রিন্ট', address_lines: [] } });
    const badProfile = {
      ...makeRenderProfile(),
      rasterFallback: { enabled: true, fontPaths: ['Z:/nope.ttf'] },
    };
    const r = renderDoc('customer_receipt', doc, badProfile);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('text_not_encodable');
  });

  it('keeps mixed-language docs printable: ASCII as text, Bangla as image', () => {
    const doc = makeDoc({
      header: { restaurant_name: 'প্রিন্ট ক্যাফে', address_lines: ['12 Main St'] },
      lines: [{ text: 'Coffee', qty: 2, unit_price: 1200, emphasis: 'none', align: 'left' }],
    });
    const r = renderDoc('customer_receipt', doc, rasterProfile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const events = decodeEscpos(r.bytes);
    expect(events.some((e) => e.kind === 'image')).toBe(true);
    expect(
      events.some((e) => e.kind === 'text' && (e as { text: string }).text.includes('Coffee')),
    ).toBe(true);
  });

  it('renders a localized bn receipt: GS v 0 images for Bangla, text + currency suffix for ASCII', () => {
    // Integration shape per api-contract §6: decode the stream and assert the
    // hybrid — raster images where the payload is Bangla, ESC/POS text where
    // it is ASCII (labels kept English by decision), currency suffix intact.
    const doc = makeDoc({
      header: { restaurant_name: 'প্রিন্ট ক্যাফে', address_lines: [] },
      meta: {
        title: 'RECEIPT',
        order_ref: 'ORD-9',
        created_at: '2026-11-25T10:00:00.000Z',
        order_time: '২৫ নভেম্বর 2026, 4:00 PM',
      },
      lines: [{ text: 'পানি', qty: 2, unit_price: 2000, emphasis: 'none', align: 'left' }],
      totals: [{ label: 'TOTAL', amount_minor: 4000, currency: 'BDT', emphasis: 'bold' }],
    });
    const r = renderDoc('customer_receipt', doc, rasterProfile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.rasterizedLines).toBeGreaterThanOrEqual(3); // name, time, item
    const events = decodeEscpos(r.bytes);
    const images = events.filter((e) => e.kind === 'image');
    expect(images.length).toBeGreaterThanOrEqual(3);
    expect(images.every((e) => (e as { dataBytes: number }).dataBytes > 0)).toBe(true);
    const totalLine = events.find(
      (e) => e.kind === 'text' && (e as { text: string }).text.includes('40.00 BDT'),
    );
    expect(totalLine).toBeDefined();
  });
});
