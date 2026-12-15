/**
 * Minimal ESC/POS decoder for the subset this renderer emits. Used to make
 * semantic assertions on byte streams in tests (research: in-house decoder
 * for the emitted subset — .research/virtual-printer-research.md §4).
 *
 * Non-control bytes outside 0x20–0x7E that are not part of a recognized
 * command surface as `<0xNN>` text events — fuzz/sanitization assertions
 * rely on this.
 */
export type DecodedEvent =
  | { kind: 'init' }
  | { kind: 'align'; value: number }
  | { kind: 'bold'; on: boolean }
  | { kind: 'reverse'; on: boolean }
  | { kind: 'size'; doubleWidth: boolean; doubleHeight: boolean }
  | { kind: 'text'; text: string }
  | { kind: 'lf' }
  | { kind: 'feed'; n: number }
  | { kind: 'cut'; full: boolean }
  | { kind: 'qr'; data: string }
  | { kind: 'barcode'; data: string }
  | { kind: 'image'; dataBytes: number }
  | { kind: 'codepage'; table: number };

export function decodeEscpos(bytes: Uint8Array): DecodedEvent[] {
  const events: DecodedEvent[] = [];
  let text = '';
  const flush = () => {
    if (text !== '') {
      events.push({ kind: 'text', text });
      text = '';
    }
  };
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i] ?? -1;
    if (b === 0x1b) {
      const cmd = bytes[i + 1];
      flush();
      if (cmd === 0x40) {
        events.push({ kind: 'init' });
        i += 2;
        continue;
      }
      if (cmd === 0x61) {
        events.push({ kind: 'align', value: bytes[i + 2] ?? -1 });
        i += 3;
        continue;
      }
      if (cmd === 0x45) {
        events.push({ kind: 'bold', on: (bytes[i + 2] ?? 0) !== 0 });
        i += 3;
        continue;
      }
      if (cmd === 0x64) {
        events.push({ kind: 'feed', n: bytes[i + 2] ?? 0 });
        i += 3;
        continue;
      }
      if (cmd === 0x74) {
        events.push({ kind: 'codepage', table: bytes[i + 2] ?? -1 });
        i += 3;
        continue;
      }
      i += 2; // unknown ESC x — skip both bytes
      continue;
    }
    if (b === 0x1d) {
      const cmd = bytes[i + 1];
      flush();
      if (cmd === 0x56) {
        // GS V [0|1|65|66] (3 bytes); bare GS V (2 bytes) = auto-feed full cut
        const p = bytes[i + 2];
        if (p === 0 || p === 1 || p === 65 || p === 66) {
          events.push({ kind: 'cut', full: p === 0 || p === 65 });
          i += 3;
        } else {
          events.push({ kind: 'cut', full: true });
          i += 2;
        }
        continue;
      }
      if (cmd === 0x76 && bytes[i + 2] === 0x30) {
        // GS v 0 m xL xH yL yH <data>
        const rowBytes = (bytes[i + 4] ?? 0) + (bytes[i + 5] ?? 0) * 256;
        const height = (bytes[i + 6] ?? 0) + (bytes[i + 7] ?? 0) * 256;
        events.push({ kind: 'image', dataBytes: rowBytes * height });
        i += 8 + rowBytes * height;
        continue;
      }
      if (cmd === 0x28 && bytes[i + 2] === 0x6b) {
        // GS ( k — QR function segments: 1d 28 6b pL pH cn fn [m] <payload>;
        // segLen counts bytes AFTER pH (cn..last). fn 80 (store) adds an m
        // byte before the data (verified live: 1d 28 6b 05 00 31 50 30 58 59).
        const segLen = (bytes[i + 3] ?? 0) + (bytes[i + 4] ?? 0) * 256;
        const fn = bytes[i + 6];
        if (fn === 0x50) {
          events.push({
            kind: 'qr',
            data: Buffer.from(bytes.slice(i + 8, i + 5 + segLen)).toString('latin1'),
          });
        }
        i += 5 + segLen;
        continue;
      }
      if (cmd === 0x21) {
        const n = bytes[i + 2] ?? 0;
        events.push({
          kind: 'size',
          doubleWidth: (n & 0x10) !== 0,
          doubleHeight: (n & 0x01) !== 0,
        });
        i += 3;
        continue;
      }
      if (cmd === 0x42) {
        // GS B n — set/cancel reverse (white-on-black) printing.
        events.push({ kind: 'reverse', on: (bytes[i + 2] ?? 0) !== 0 });
        i += 3;
        continue;
      }
      // Barcode parameter commands emitted by node-thermal-printer before the
      // data command: GS H (HRI pos), GS f (HRI font), GS W (width), GS h
      // (height) — each 3 bytes (1d cmd n).
      if (cmd === 0x48 || cmd === 0x66 || cmd === 0x77 || cmd === 0x68) {
        i += 3;
        continue;
      }
      if (cmd === 0x6b) {
        // GS k m n <n data bytes> (function-B shape as emitted by
        // node-thermal-printer). For m=73 (CODE128) the payload carries a
        // `{B` subset-designation prefix (counted in n).
        const n = bytes[i + 3] ?? 0;
        events.push({
          kind: 'barcode',
          data: Buffer.from(bytes.slice(i + 4, i + 4 + n)).toString('latin1'),
        });
        i += 4 + n;
        continue;
      }
      i += 2;
      continue;
    }
    if (b === 0x0a) {
      flush();
      events.push({ kind: 'lf' });
      i += 1;
      continue;
    }
    if (b >= 0x20 && b <= 0x7e) {
      text += String.fromCharCode(b);
      i += 1;
      continue;
    }
    flush();
    events.push({ kind: 'text', text: `<0x${b.toString(16).padStart(2, '0')}>` });
    i += 1;
  }
  flush();
  return events;
}

/**
 * Physical lines reconstructed from the decoded stream: text events are
 * accumulated across style/command boundaries until each `lf`. Images, QR
 * and other inline payloads appear as gaps (they carry no text).
 */
export function decodeLines(bytes: Uint8Array): string[] {
  const lines: string[] = [];
  let current = '';
  for (const event of decodeEscpos(bytes)) {
    if (event.kind === 'text') current += event.text;
    else if (event.kind === 'lf') {
      lines.push(current);
      current = '';
    }
  }
  if (current !== '') lines.push(current);
  return lines;
}

/**
 * Printed width of each physical line in PRINTER COLUMNS: text under GS !
 * double-width occupies two columns per character. This is what the paper
 * sees — `decodeLines().length` is only the character count, so a
 * double-width line can fit the char count yet still overflow the paper.
 */
export function decodeLineWidths(bytes: Uint8Array): number[] {
  const widths: number[] = [];
  let doubleWidth = false;
  let current = 0;
  for (const event of decodeEscpos(bytes)) {
    if (event.kind === 'size') doubleWidth = event.doubleWidth;
    else if (event.kind === 'text') current += event.text.length * (doubleWidth ? 2 : 1);
    else if (event.kind === 'lf') {
      widths.push(current);
      current = 0;
    }
  }
  if (current !== 0) widths.push(current);
  return widths;
}
