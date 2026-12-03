import { applyCut, separator, writeText, type RenderContext } from './context';
import type { DocV1 } from './doc';
import { formatQty, wrapText } from './layout';
import { sanitizeText } from './sanitize';

/**
 * Kitchen/bar/station ticket. Presentation decisions: title + order ref +
 * table big and centered (rush readability), quantities as prominent `2x`
 * tokens (double_width — width-only GS ! scaling bundles bold while keeping
 * ONE glyph height per line: mixed glyph sizes on one ESC/POS line have
 * printer-dependent baselines, so the qty rode above the name — 974c1eb),
 * item names wrapped under the quantity indent, notes bold with a
 * `*` marker. Prices, totals, payments, QR and barcodes are deliberately
 * omitted from tickets (warnings recorded when the payload carries them) —
 * a kitchen ticket carries no money.
 */
export function renderKitchen(doc: DocV1, ctx: RenderContext): void {
  const { enc } = ctx;
  const width = ctx.profile.charsPerLine;

  enc.setAlign('center');
  writeText(ctx, sanitizeText(doc.meta.title).text, 'center', 'double');
  writeText(ctx, sanitizeText(doc.meta.order_ref).text, 'center', 'double_height');
  if (doc.meta.table !== undefined) {
    writeText(ctx, `Table: ${sanitizeText(doc.meta.table).text}`, 'center', 'double_height');
  }
  // Order time: the server's preformatted meta.order_time (REQUIRED) is
  // the single source of truth — rendered VERBATIM, the server owns the
  // timezone and the agent never converts to its device clock. Labeled so
  // staff know which clock it is: the ORDER time, not the print time
  // (delta tickets carry that in the footer).
  writeText(ctx, `Order: ${sanitizeText(doc.meta.order_time).text}`, 'center', 'none');
  separator(ctx);

  enc.setAlign('left');
  for (const line of doc.lines) {
    const text = sanitizeText(line.text).text;
    const qtyToken = line.qty !== undefined ? `${formatQty(line.qty)}x` : '';
    // The double-wide token occupies TWO normal columns per character: cost
    // its footprint in normal-width columns (chars + trailing separator
    // space, x2) so the wrap width and the continuation padding both line
    // up under the name column.
    const indent = qtyToken === '' ? 0 : (qtyToken.length + 1) * 2;
    const bodyWidth = Math.max(8, width - indent);
    if (qtyToken !== '') {
      // Quantity token: prominent AND baseline-safe. `double_width` (GS !
      // 0x10) doubles the token's horizontal footprint while width-only
      // scaling keeps ONE glyph height per line — the 974c1eb rationale
      // (mixed GS ! sizes on one ESC/POS line have a printer-dependent
      // baseline, which lifted the qty above the name) still holds, and
      // bold rides along per the non-normal-size convention.
      enc.setEmphasis('double_width');
      enc.text(`${qtyToken} `);
    }
    const nameLines = wrapText(text, bodyWidth);
    if (nameLines.length === 1 && nameLines[0] === '') {
      enc.newline(); // empty-after-sanitize name: terminate the pending qty line
    }
    nameLines.forEach((nameLine, i) => {
      if (nameLine === '') return;
      if (i > 0) enc.text(' '.repeat(indent));
      writeText(ctx, nameLine, 'left', line.emphasis);
    });
    if (line.note !== undefined) {
      // Post-wrap indentation — wrapText splits on spaces, so a prepended
      // indent would be dropped.
      for (const noteLine of wrapText(
        `* ${sanitizeText(line.note).text}`,
        Math.max(8, width - 2),
      )) {
        writeText(ctx, `  ${noteLine}`, 'left', 'bold');
      }
    }
  }

  if (doc.footer.text_lines.length > 0) {
    separator(ctx);
    for (const footer of doc.footer.text_lines) {
      writeText(ctx, sanitizeText(footer).text, 'center', 'none');
    }
  }
  if (doc.footer.qr_data !== undefined) ctx.summary.warnings.push('qr_skipped_kitchen');
  if (doc.footer.barcode_data !== undefined) ctx.summary.warnings.push('barcode_skipped_kitchen');

  applyCut(ctx, doc.station_hints.cut);
}
