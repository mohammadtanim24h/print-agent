import { applyCut, separator, writeText, type RenderContext } from './context';
import type { DocV1 } from './doc';
import { formatQty, wrapText } from './layout';
import { sanitizeText } from './sanitize';

/**
 * Kitchen/bar/station ticket. Presentation decisions: title + order ref +
 * table big and centered (rush readability), quantities as prominent `2x`
 * tokens (BOLD, not double-height — mixed glyph sizes on one ESC/POS line
 * have printer-dependent baselines, so the qty rode above the name),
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
    const indent = qtyToken === '' ? 0 : qtyToken.length + 1;
    const bodyWidth = Math.max(8, width - indent);
    if (qtyToken !== '') {
      // Quantity token: boldest thing on the ticket. `bold` (not
      // double_height) keeps the qty and the name at the same glyph
      // height — one ESC/POS line mixing GS ! sizes has a
      // printer-dependent baseline, which lifted the qty above the name.
      enc.setEmphasis('bold');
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
