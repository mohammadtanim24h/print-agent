import {
  applyCut,
  separator,
  writeBarcode,
  writeQr,
  writeText,
  writeTwoColumns,
  writeWrapped,
  type RenderContext,
} from './context';
import type { DocV1 } from './doc';
import { formatMinorUnits, formatQty, wrapText } from './layout';
import { sanitizeText } from './sanitize';

/**
 * Customer receipt. Presentation decisions: header centered (name double
 * height), items as qty-name/price two-column rows with wrapped names and
 * indented notes, totals with negative amounts (discounts), payments with
 * change, centered footer + QR + barcode, then safe cut. The RFC 3339
 * timestamp is rendered verbatim — the renderer never reads the clock.
 *
 * Currency (2026-12-03 presentation move): the ISO code renders beside
 * each ITEM-LINE price ("250.00 BDT"), not on totals/payments — one
 * currency per document is enough, bare totals keep the right column
 * tight. The wire layout is unchanged: the server still stamps the code
 * on totals entries only, and the renderer takes the FIRST totals entry
 * carrying `currency` as the doc-wide code (the server emits one
 * deployment-wide code on every entry; schema keeps the key on totals).
 * No totals currency → bare line prices, byte-identical to the legacy
 * layout.
 */
export function renderReceipt(doc: DocV1, ctx: RenderContext): void {
  const { enc } = ctx;
  const currency = doc.totals.find((t) => t.currency !== undefined)?.currency;

  enc.setAlign('center');
  for (const line of wrapText(
    sanitizeText(doc.header.restaurant_name).text,
    ctx.profile.charsPerLine,
  )) {
    writeText(ctx, line, 'center', 'double_height');
  }
  for (const address of doc.header.address_lines) {
    writeText(ctx, sanitizeText(address).text, 'center', 'none');
  }
  if (doc.header.phone !== undefined) {
    writeText(ctx, `Tel: ${sanitizeText(doc.header.phone).text}`, 'center', 'none');
  }
  if (doc.header.tax_id !== undefined) {
    writeText(ctx, `Tax ID: ${sanitizeText(doc.header.tax_id).text}`, 'center', 'none');
  }
  if (doc.header.logo_asset_id !== undefined) {
    ctx.summary.warnings.push('logo_skipped_no_asset_store'); // asset pipeline deferred (R-VAL-9)
  }
  separator(ctx);

  enc.setAlign('left');
  writeText(ctx, `Order: ${sanitizeText(doc.meta.order_ref).text}`, 'left', 'bold');
  if (doc.meta.table !== undefined)
    writeText(ctx, `Table: ${sanitizeText(doc.meta.table).text}`, 'left', 'none');
  if (doc.meta.server_name !== undefined)
    writeText(ctx, `Server: ${sanitizeText(doc.meta.server_name).text}`, 'left', 'none');
  // Server-preformatted order time (REQUIRED) rendered verbatim — the
  // server owns the timezone; no device-clock conversion.
  writeText(ctx, sanitizeText(doc.meta.order_time).text, 'left', 'none');
  separator(ctx);

  for (const line of doc.lines) {
    const text = sanitizeText(line.text).text;
    const qty = line.qty !== undefined ? `${formatQty(line.qty)} x ` : '';
    const price =
      line.unit_price !== undefined
        ? currency !== undefined
          ? `${formatMinorUnits(line.unit_price)} ${sanitizeText(currency).text}`
          : formatMinorUnits(line.unit_price)
        : undefined;
    if (price !== undefined && line.align === 'left') {
      writeTwoColumns(ctx, qty + text, price, line.emphasis);
    } else {
      writeWrapped(ctx, qty + text, line.emphasis, line.align);
    }
    if (line.note !== undefined) {
      // Wrap at width-2 first, then indent: wrapText splits on spaces, so a
      // pre-pended indent would be dropped on the first wrap segment.
      for (const noteLine of wrapText(sanitizeText(line.note).text, ctx.profile.charsPerLine - 2)) {
        writeText(ctx, `  ${noteLine}`, 'left', 'none');
      }
    }
  }

  if (doc.totals.length > 0) {
    separator(ctx);
    for (const total of doc.totals) {
      // Bare amounts on totals/payments — the doc-wide currency code
      // already appears beside every item-line price (see header note),
      // so repeating it per total row adds width without information.
      writeTwoColumns(
        ctx,
        sanitizeText(total.label).text,
        formatMinorUnits(total.amount_minor),
        total.emphasis === 'bold' ? 'bold' : 'none',
      );
    }
  }

  if (doc.payments.length > 0) {
    separator(ctx);
    for (const payment of doc.payments) {
      writeTwoColumns(
        ctx,
        sanitizeText(payment.method).text,
        formatMinorUnits(payment.amount_minor),
        'none',
      );
      if (payment.change_minor !== undefined) {
        writeTwoColumns(ctx, 'Change', formatMinorUnits(payment.change_minor), 'none');
      }
    }
  }

  if (doc.footer.text_lines.length > 0) {
    separator(ctx);
    enc.setAlign('center');
    for (const footer of doc.footer.text_lines) {
      writeText(ctx, sanitizeText(footer).text, 'center', 'none');
    }
  }
  writeQr(ctx, doc.footer.qr_data);
  writeBarcode(ctx, doc.footer.barcode_data);

  applyCut(ctx, doc.station_hints.cut);
}
