/**
 * Raster primitives shared by the encoder and the canvas rasterizer.
 *
 * Unicode raster-text fallback (Bangla etc.). Policy: UTF-8 is never sent
 * directly to the printer (mojibake on the dominant fleet — R-VAL-1); instead
 * non-ASCII strings are rasterized with a bundled OFL font and emitted as
 * GS v 0 raster bit images. Shaping fidelity on real hardware is still
 * hardware-validation territory (R-VAL-1); this module guarantees the
 * pipeline: text → mono bitmap → GS v 0, bounded in size, deterministic
 * within an environment.
 *
 * Quality pipeline: text is drawn at SUPER_SAMPLE× the target dot size,
 * sized by measured ink bounds (actualBoundingBoxAscent/Descent — never a
 * line-height guess, so Bangla matras/descenders cannot clip), box-averaged
 * down and 1-bit thresholded for sharp strokes. Emphasis 'bold'/'double'
 * adds synthetic bold (stroke under fill); align 'center'/'right' offsets
 * the ink inside a full-line bitmap so the printed image itself carries the
 * alignment.
 */
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import type { Align, Emphasis } from './doc';

export interface RasterBitmap {
  width: number;
  height: number;
  /** 1 bit per pixel, rows padded to whole bytes, MSB-first. */
  data: Uint8Array;
}

/** GS v 0 m xL xH yL yH <data> — raster bit image, mode 0 (normal). */
export function packMonoToGsV0(bmp: RasterBitmap): Uint8Array {
  const rowBytes = Math.ceil(bmp.width / 8);
  if (
    !Number.isInteger(bmp.width) ||
    !Number.isInteger(bmp.height) ||
    bmp.width < 1 ||
    bmp.height < 1
  ) {
    throw new TypeError('invalid bitmap dimensions');
  }
  if (bmp.data.length !== rowBytes * bmp.height) {
    throw new TypeError(
      `data length ${String(bmp.data.length)} does not match ${String(rowBytes * bmp.height)}`,
    );
  }
  const header = [
    0x1d,
    0x76,
    0x30,
    0x00,
    rowBytes & 0xff,
    (rowBytes >> 8) & 0xff,
    bmp.height & 0xff,
    (bmp.height >> 8) & 0xff,
  ];
  return Uint8Array.from([...header, ...bmp.data]);
}

export interface TextRasterizer {
  rasterize(
    text: string,
    maxWidthDots: number,
    fontPx?: number,
    align?: Align,
    emphasis?: Emphasis,
  ): RasterBitmap;
}

const FONT_ALIAS = 'PrintAgentFallback';
const registered = new Set<string>();

/** Supersampling factor — text is drawn at 3× and box-averaged down. */
const SUPER_SAMPLE = 3;
/** Default output font size in dots (was 24 — thin/broken at 1-bit). */
const DEFAULT_FONT_PX = 30;
/** Shrink-to-fit floor in dots (legacy behavior). */
const MIN_FONT_PX = 12;
/** Anti-alias padding around the ink box, in supersampled pixels. */
const PAD_SS = 2 * SUPER_SAMPLE;
/** Synthetic-bold stroke width in output dots (scaled by SS when drawing). */
const BOLD_STROKE_PX = 1.1;
/** 1-bit threshold: mean luminance > 0.5 normalized is unprinted. */
const INK_THRESHOLD = 127.5;

export function createCanvasRasterizer(fontPaths: string[]): TextRasterizer | null {
  try {
    for (const p of fontPaths) {
      if (registered.has(p)) continue;
      // @napi-rs/canvas returns null instead of throwing for an unusable
      // path; a null here must fail the rasterizer, not silently fall back
      // to a system font (mojibake risk — R-VAL-1).
      if (GlobalFonts.registerFromPath(p, FONT_ALIAS) === null) return null;
      registered.add(p);
    }
    return {
      rasterize(text, maxWidthDots, fontPx = DEFAULT_FONT_PX, align = 'left', emphasis = 'none') {
        // 1. Shrink-to-fit (legacy behavior), measured at the supersampled
        //    size for precision.
        const measureCtx = createCanvas(1, 1).getContext('2d');
        let size = fontPx;
        measureCtx.font = `${String(size * SUPER_SAMPLE)}px "${FONT_ALIAS}"`;
        let metrics = measureCtx.measureText(text);
        if (metrics.width / SUPER_SAMPLE > maxWidthDots) {
          size = Math.max(
            MIN_FONT_PX,
            Math.floor((size * maxWidthDots * SUPER_SAMPLE) / metrics.width),
          );
          measureCtx.font = `${String(size * SUPER_SAMPLE)}px "${FONT_ALIAS}"`;
          metrics = measureCtx.measureText(text);
        }
        // 2. Ink bounds drive the bitmap size (never a ceil(fontPx * 1.45)
        //    line-height guess): this is what stops Bangla matras and
        //    descenders from clipping at the top/bottom edges. Fallbacks
        //    keep the path safe if a backend omits the metrics.
        const ascent = metrics.actualBoundingBoxAscent;
        const descent = metrics.actualBoundingBoxDescent;
        const ascentSS =
          typeof ascent === 'number' && ascent >= 0 ? ascent : size * SUPER_SAMPLE * 0.9;
        const descentSS =
          typeof descent === 'number' && descent >= 0 ? descent : size * SUPER_SAMPLE * 0.3;
        // 3. Tight bitmap for left-aligned lines (smaller GS v 0 payloads);
        //    full-line width for center/right so the ink offset below is
        //    real — and consistent with printers that also position images
        //    via ESC a (ink centered in the bitmap stays centered when the
        //    bitmap itself is centered).
        const measuredOut = metrics.width / SUPER_SAMPLE;
        const bitmapWidth = Math.max(1, Math.min(maxWidthDots, Math.ceil(measuredOut)));
        const lineWidth = align === 'left' ? bitmapWidth : Math.max(1, Math.floor(maxWidthDots));
        // Height rounded up to a whole supersample multiple so the box
        // downscale divides evenly; padding keeps anti-aliased edges alive.
        const inkSpanSS = Math.ceil((ascentSS + descentSS) / SUPER_SAMPLE) * SUPER_SAMPLE;
        const canvasW = lineWidth * SUPER_SAMPLE;
        const canvasH = inkSpanSS + 2 * PAD_SS;
        const canvas = createCanvas(canvasW, canvasH);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvasW, canvasH);
        ctx.font = `${String(size * SUPER_SAMPLE)}px "${FONT_ALIAS}"`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = 'black';
        const baselineY = Math.ceil(ascentSS) + PAD_SS;
        // 4. Alignment offsets the ink inside the bitmap (writeText
        //    forwards align — the old path dropped it).
        const x =
          align === 'center'
            ? Math.max(0, (canvasW - metrics.width) / 2)
            : align === 'right'
              ? Math.max(0, canvasW - metrics.width)
              : 0;
        // 5. Synthetic bold replaces the thin/broken 1-bit strokes under
        //    emphasis ('double' implies bold in ESC/POS; 'reverse' is not
        //    representable in this bitmap path and keeps plain weight).
        if (emphasis === 'bold' || emphasis === 'double') {
          ctx.lineWidth = BOLD_STROKE_PX * SUPER_SAMPLE;
          ctx.lineJoin = 'round';
          ctx.strokeText(text, x, baselineY);
        }
        ctx.fillText(text, x, baselineY);
        // 6. Box-average the luminance over each SS×SS block, then
        //    1-bit threshold: mean > 0.5 normalized maps to white
        //    (unprinted). Bit 1 = black dot (packMonoToGsV0 convention).
        //    The canvas is pre-filled white, so alpha is 255 everywhere and
        //    luminance alone decides.
        const { data: rgba } = ctx.getImageData(0, 0, canvasW, canvasH);
        const outH = canvasH / SUPER_SAMPLE;
        const rowBytes = Math.ceil(lineWidth / 8);
        const out = new Uint8Array(rowBytes * outH);
        for (let oy = 0; oy < outH; oy++) {
          for (let ox = 0; ox < lineWidth; ox++) {
            let sum = 0;
            for (let dy = 0; dy < SUPER_SAMPLE; dy++) {
              const rowBase = (oy * SUPER_SAMPLE + dy) * canvasW;
              for (let dx = 0; dx < SUPER_SAMPLE; dx++) {
                const idx = (rowBase + ox * SUPER_SAMPLE + dx) * 4;
                const r = rgba[idx] ?? 255;
                const g = rgba[idx + 1] ?? 255;
                const b = rgba[idx + 2] ?? 255;
                sum += r * 0.299 + g * 0.587 + b * 0.114;
              }
            }
            if (sum / (SUPER_SAMPLE * SUPER_SAMPLE) <= INK_THRESHOLD) {
              const byteIdx = oy * rowBytes + (ox >> 3);
              out[byteIdx] = (out[byteIdx] ?? 0) | (0x80 >> (ox & 7));
            }
          }
        }
        return { width: lineWidth, height: outH, data: out };
      },
    };
  } catch {
    // Missing/unreadable font or canvas backend — caller decides policy
    // (render fails with text_not_encodable rather than printing mojibake).
    return null;
  }
}
