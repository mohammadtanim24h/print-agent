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
 * Currency (2026-12-03 presentation move): items render as a table with a
 * bold QTY / ITEM / PRICE(CODE) header row — the ISO code appears ONCE in
 * the header (never a symbol; thermal-printer font safety), rows carry
 * bare amounts. The wire layout is unchanged: the server still stamps the
 * code on totals entries only, and the renderer takes the FIRST totals
 * entry carrying `currency` as the doc-wide code (the server emits one
 * deployment-wide code on every entry; schema keeps the key on totals).
 * No totals currency → bare "PRICE" header. Totals/payments render bare
 * amounts too.
 */
export function renderReceipt(doc: DocV1, ctx: RenderContext): void {
  const { enc } = ctx;
  const currency = doc.totals.find((t) => t.currency !== undefined)?.currency;

  // Item-table column math (doc-wide so rows align like a table): qty
  // numbers right-aligned in their column, prices right-aligned in theirs.
  // Columns are assembled manually — splitTwoColumns/wrapText collapse
  // multi-space runs, which would destroy the column padding.
  const priceable = doc.lines.filter(
    (l): l is typeof l & { unit_price: number } => l.align === 'left' && l.unit_price !== undefined,
  );
  const numWidth = Math.max(0, ...priceable.map((l) => (l.qty !== undefined ? formatQty(l.qty).length : 0)));
  const priceWidth = Math.max(0, ...priceable.map((l) => formatMinorUnits(l.unit_price).length));
  const itemIndent = numWidth + 3; // qty number column + " x " separator
  const nameWidth = Math.max(8, ctx.profile.charsPerLine - itemIndent - priceWidth - 2);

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

  if (priceable.length > 0) {
    // Table header: QTY aligned over the qty column, ITEM where names
    // start, PRICE(CODE) right-aligned over the price column.
    const headerRight =
      currency !== undefined ? `PRICE(${sanitizeText(currency).text})` : 'PRICE';
    const headerLeft = `QTY${' '.repeat(numWidth)}ITEM`;
    const headerPad = Math.max(headerLeft.length + 2, ctx.profile.charsPerLine - headerRight.length);
    writeText(ctx, `${headerLeft.padEnd(headerPad)}${headerRight}`, 'left', 'bold');
  }

  for (const line of doc.lines) {
    const text = sanitizeText(line.text).text;
    // Direct condition (not an aliased boolean): TS narrows `unit_price`
    // only through the in-place guard, not the extracted binding.
    if (line.align === 'left' && line.unit_price !== undefined) {
      const qtyPrefix =
        line.qty !== undefined ? `${formatQty(line.qty).padStart(numWidth)} x ` : '';
      const price = formatMinorUnits(line.unit_price).padStart(priceWidth);
      const nameLines = wrapText(text, nameWidth);
      if (nameLines.length === 1 && nameLines[0] === '') {
        writeText(
          ctx,
          `${qtyPrefix.padEnd(ctx.profile.charsPerLine - price.length)}${price}`,
          'left',
          line.emphasis,
        ); // empty-after-sanitize name: price-only row
      } else {
        nameLines.forEach((nameLine, i) => {
          if (i === 0) {
            writeText(
              ctx,
              `${(qtyPrefix + nameLine).padEnd(ctx.profile.charsPerLine - price.length)}${price}`,
              'left',
              line.emphasis,
            );
          } else {
            writeText(ctx, `${' '.repeat(itemIndent)}${nameLine}`, 'left', line.emphasis);
          }
        });
      }
    } else {
      const qty = line.qty !== undefined ? `${formatQty(line.qty)} x ` : '';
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
