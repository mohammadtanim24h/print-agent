import { applyCut, separator, writeText, writeWrapped, type RenderContext } from './context';
import type { DocV1 } from './doc';
import { columnsForEmphasis, formatQty, wrapText } from './layout';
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
  // Every header field wraps: double-width emphasis halves the columns, so a
  // long title/table/ref must break instead of running off the paper edge.
  writeWrapped(ctx, sanitizeText(doc.meta.title).text, 'double', 'center');
  writeWrapped(ctx, sanitizeText(doc.meta.order_ref).text, 'double_height', 'center');
  if (doc.meta.table !== undefined) {
    writeWrapped(ctx, `Table: ${sanitizeText(doc.meta.table).text}`, 'double_height', 'center');
  }
  // Order time: the server's preformatted meta.order_time (REQUIRED) is
  // the single source of truth — rendered VERBATIM, the server owns the
  // timezone and the agent never converts to its device clock. Labeled so
  // staff know which clock it is: the ORDER time, not the print time
  // (delta tickets carry that in the footer).
  writeWrapped(ctx, `Order: ${sanitizeText(doc.meta.order_time).text}`, 'none', 'center');
  separator(ctx);

  enc.setAlign('left');
  for (const line of doc.lines) {
    const text = sanitizeText(line.text).text;
    const qtyToken = line.qty !== undefined ? `${formatQty(line.qty)}x` : '';
    // Double-width emphasis halves the printable columns for this item.
    const rowWidth = columnsForEmphasis(line.emphasis, width);
    const qtyIndent = qtyToken === '' ? 0 : qtyToken.length + 1;
    // A qty token that leaves no printable columns beside it gets its own
    // line rather than pushing the name off the paper edge.
    const qtyOwnLine = qtyToken !== '' && qtyIndent >= rowWidth;
    const indent = qtyOwnLine ? 0 : qtyIndent;
    const bodyWidth = Math.max(1, rowWidth - indent);
    if (qtyToken !== '') {
      // Quantity token: boldest thing on the ticket. `bold` (not
      // double_height) keeps the qty and the name at the same glyph
      // height — one ESC/POS line mixing GS ! sizes has a
      // printer-dependent baseline, which lifted the qty above the name.
      enc.setEmphasis('bold');
      enc.text(qtyOwnLine ? qtyToken : `${qtyToken} `);
      if (qtyOwnLine) enc.newline();
    }
    const nameLines = wrapText(text, bodyWidth);
    if (nameLines.length === 1 && nameLines[0] === '') {
      // Empty-after-sanitize name: terminate the pending qty line (already
      // terminated when the qty token got its own line).
      if (!qtyOwnLine) enc.newline();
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
        Math.max(1, width - 2),
      )) {
        writeText(ctx, `  ${noteLine}`, 'left', 'bold');
      }
    }
  }

  if (doc.footer.text_lines.length > 0) {
    separator(ctx);
    for (const footer of doc.footer.text_lines) {
      writeWrapped(ctx, sanitizeText(footer).text, 'none', 'center');
    }
  }
  if (doc.footer.qr_data !== undefined) ctx.summary.warnings.push('qr_skipped_kitchen');
  if (doc.footer.barcode_data !== undefined) ctx.summary.warnings.push('barcode_skipped_kitchen');

  applyCut(ctx, doc.station_hints.cut);
}
