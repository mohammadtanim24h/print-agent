import { z } from 'zod';

/**
 * Doc model v1 — the normative payload of `docs/api-contract.md` §2 ("Document
 * model v1"). Strict
 * schemas: unknown fields inside payloads are rejected, not ignored (ADR-11).
 * String limits are BYTES of UTF-8 per the contract's "hard limits", so a
 * helper is used instead of zod's UTF-16-code-unit `max()`.
 */
export const PAYLOAD_MAX_BYTES = 32 * 1024;

const bytes = (max: number) =>
  z
    .string()
    .refine(
      (s) => Buffer.byteLength(s, 'utf8') <= max,
      `must be at most ${String(max)} UTF-8 bytes`,
    );

export const EMPHASIS = [
  'none',
  'bold',
  'double_height',
  'double',
  'reverse',
  'double_width',
] as const;
export const ALIGN = ['left', 'center', 'right'] as const;
export type Emphasis = (typeof EMPHASIS)[number];
export type Align = (typeof ALIGN)[number];

export const DocLineSchema = z.strictObject({
  // 320 bytes (raised 2026-12-20 from 96): the server emits an order note as
  // one `ORDER NOTE: <note>` text line and the saved note can be up to 255
  // ASCII chars (orders.note varchar(255)). The 12-byte prefix + 255 = 267 B,
  // and a delta `WAS: <previous note>` line is 5 + 255 = 260 B — both fit.
  // Names and other line chrome stay well under the old 96. The renderer
  // wraps any text line to the printer's column count afterwards, so width is
  // not a concern; the cap is only what keeps a legitimately saved note on
  // the wire.
  text: bytes(320),
  // Monetary integers are capped at 2^53-1: above that, JS numbers silently
  // lose the low-order cents.
  qty: z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  unit_price: z.number().int().max(Number.MAX_SAFE_INTEGER).optional(), // integer minor units; negative = discount
  // 120 bytes (raised 2026-12-20 from 64): mirrors order_details.note
  // varchar(120) / the API's max:120 item-note validation so a saved prep
  // note reaches the kitchen ticket whole instead of being clamped on the
  // wire. The renderer wraps it at paper width (indented, bold, `*` marker).
  note: bytes(120).optional(),
  emphasis: z.enum(EMPHASIS).default('none'),
  align: z.enum(ALIGN).default('left'),
});

export const DocV1Schema = z.strictObject({
  header: z.strictObject({
    // 100 bytes — matches the dashboard's settings validation (name max 100,
    // printable ASCII only). The pre-2026-12-15 cap was 64, which silently
    // truncated longer names on paper: "The Cafe Rio Ltd. (Mirpur Branch)
    // The Cafe Rio Ltd. (Mirpur Branch)" (67 B) printed cut at "...(Mirpur
    // Bra". The name is a single wire string (no name_lines), so the cap is
    // what keeps a name printable at all — the renderer wraps it to the
    // paper width afterwards.
    restaurant_name: bytes(100),
    address_lines: z.array(bytes(48)).max(6),
    phone: bytes(24).optional(),
    tax_id: bytes(32).optional(),
    logo_asset_id: z.uuid().optional(),
  }),
  meta: z.strictObject({
    title: bytes(24),
    order_ref: bytes(24),
    // RFC 3339 UTC — offset form accepted alongside `Z` (see cloud schemas).
    // Machine-readable instant; the printed order time is order_time below.
    created_at: z.iso.datetime({ offset: true }),
    // Server-formatted order time in the deployment's timezone ("21 Nov
    // 2026, 10:09 PM") — the SINGLE SOURCE OF TRUTH for the printed order
    // time; the agent renders it verbatim (labeled on tickets). REQUIRED:
    // the platform is pre-production with a single server implementation,
    // so there is deliberately NO fallback — a payload without it is a
    // contract violation and must reject (invalid_doc), never silently
    // re-convert created_at on the device clock.
    // 64 B: localized formats exceed 32 (e.g. bn "07 মার্চ 2026, 3:45 দুপুর"
    // = 45 bytes; api-contract §2 cap raise 2026-11-25).
    order_time: bytes(64),
    server_name: bytes(32).optional(),
    table: bytes(16).optional(),
  }),
  lines: z.array(DocLineSchema).max(200),
  totals: z
    .array(
      z.strictObject({
        // 64 B: localized labels (ar-SA "المجموع الكلي" etc., api-contract §2
        // cap raise 2026-11-25) overflowed the old 24-byte cap.
        label: bytes(64),
        amount_minor: z.number().int().max(Number.MAX_SAFE_INTEGER),
        // ISO 4217 code rendered as a suffix next to the amount
        // ("1,250.00 BDT"); omitted when the server has no currency code.
        currency: bytes(8).optional(),
        emphasis: z.enum(['none', 'bold']).default('none'),
      }),
    )
    .default([]),
  payments: z
    .array(
      z.strictObject({
        method: bytes(16),
        amount_minor: z.number().int().max(Number.MAX_SAFE_INTEGER),
        change_minor: z.number().int().max(Number.MAX_SAFE_INTEGER).optional(),
      }),
    )
    .default([]),
  footer: z
    .strictObject({
      // 96 B per entry: customer footer defaults + delta chrome are
      // localized (api-contract §2 cap raise 2026-11-25).
      text_lines: z.array(bytes(96)).max(8),
      qr_data: bytes(512).optional(),
      barcode_data: bytes(48).optional(),
    })
    .default({ text_lines: [] }),
  station_hints: z
    .strictObject({
      copies: z.number().int().min(1).max(4).optional(),
      cut: z.enum(['full', 'partial', 'none']).optional(),
    })
    .default({}),
});

export type DocV1Input = z.input<typeof DocV1Schema>;
export type DocV1 = z.output<typeof DocV1Schema>;

export const DOC_TYPES = [
  'customer_receipt',
  'kitchen_ticket',
  'bar_ticket',
  'station_ticket',
] as const;
export type DocType = (typeof DOC_TYPES)[number];
