import type { Emphasis } from './doc';

/**
 * Pure text layout for fixed-width receipt columns. All inputs are already
 * sanitized (control chars stripped), so `length` is a safe width proxy.
 */

/**
 * Printable columns for an emphasis. `double` and `double_width` both set the
 * GS ! double-width bit, so every glyph consumes two columns and only half the
 * characters fit on one physical line.
 */
export function columnsForEmphasis(emphasis: Emphasis, charsPerLine: number): number {
  const doubleWidth = emphasis === 'double' || emphasis === 'double_width';
  return Math.max(1, doubleWidth ? Math.floor(charsPerLine / 2) : charsPerLine);
}

export function wrapText(text: string, width: number): string[] {
  const w = Math.max(1, width);
  const words = text.split(' ').filter((word) => word !== '');
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';
  for (let word of words) {
    if (word.length > w) {
      if (current !== '') {
        lines.push(current);
        current = '';
      }
      while (word.length > w) {
        lines.push(word.slice(0, w));
        word = word.slice(w);
      }
      current = word;
      continue;
    }
    if (current === '') current = word;
    else if (current.length + 1 + word.length <= w) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== '') lines.push(current);
  return lines;
}

export function splitTwoColumns(left: string, right: string, width: number, gap = 2): string[] {
  if (right.length >= width - 1) return wrapText(`${left} ${right}`, width);
  const leftWidth = Math.max(1, width - right.length - gap);
  const leftLines = wrapText(left, leftWidth);
  const first = leftLines[0] ?? '';
  return [first.padEnd(width - right.length, ' ') + right, ...leftLines.slice(1)];
}

/**
 * Lays out one priced item row: `qtyPrefix + name` on the left, the amount
 * flush right. Every returned line fits `width` — the amount never pushes the
 * name past the paper edge. When the amount leaves less than `minNameWidth`
 * columns for the name, the amount moves to its own right-aligned line(s)
 * instead of clipping either column.
 */
export function itemRowLines(
  qtyPrefix: string,
  name: string,
  amount: string,
  width: number,
  minNameWidth = 8,
): string[] {
  const w = Math.max(1, width);
  const nameBudget = w - qtyPrefix.length - amount.length;
  if (nameBudget >= minNameWidth) {
    return wrapText(name, nameBudget).map((line, i) =>
      i === 0
        ? `${(qtyPrefix + line).padEnd(w - amount.length, ' ')}${amount}`
        : `${' '.repeat(qtyPrefix.length)}${line}`,
    );
  }
  // Not enough room for both columns: name block first, then the amount
  // right-aligned on its own line(s) — information is never clipped away.
  const stacked = wrapText(name, Math.max(1, w - qtyPrefix.length)).map((line, i) =>
    (i === 0 ? qtyPrefix + line : ' '.repeat(qtyPrefix.length) + line).trimEnd(),
  );
  return [...stacked, ...wrapText(amount, w).map((line) => line.padStart(w, ' '))];
}

export function formatQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(Number(qty.toFixed(3)));
}

export function formatMinorUnits(amountMinor: number): string {
  const sign = amountMinor < 0 ? '-' : '';
  const abs = Math.abs(amountMinor);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}.${frac}`;
}
