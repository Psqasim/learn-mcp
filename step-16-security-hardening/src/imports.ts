// Bulk order imports: reading the CSV and writing one batch of it. Shared by
// the tools (src/import-tools.ts) and the queue consumer
// (src/import-consumer.ts). Every statement filters on org_id and runs inside
// forTenant, so row-level security applies too.
import type { Client } from "pg";
import { z } from "zod";
import { CREATE_ORDER_SQL } from "./orders";

export const MAX_CSV_CHARS = 100_000;
// The whole file is queued in one sendBatch call, which takes 256 KB.
export const MAX_CSV_BYTES = 150_000;
// Longer than a message can live: 3 retries, then up to 100 on the dead-letter
// queue, at most 15 minutes apart. An import still unfinished after this will
// never finish, whatever went wrong.
export const GIVE_UP_AFTER_MS = 48 * 60 * 60 * 1000;
export const MAX_IMPORT_ROWS = 1000;
export const MAX_LINE_CHARS = 500;
export const ROWS_PER_MESSAGE = 50;
export const CSV_HEADER = "order_date,customer,product,quantity";

// One queue message: the step 7 tenant envelope plus up to 50 raw rows. The
// consumer checks the shape, and trusts nothing in it beyond that: membership
// and role are looked up again.
export const importMessageSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
  importId: z.uuid(),
  rows: z
    .array(z.object({ row: z.number().int().min(2), line: z.string().max(MAX_LINE_CHARS) }))
    .min(1)
    .max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;
export type ImportRow = ImportMessage["rows"][number];

// One line of CSV: commas, with "quoted, fields" and "" for a quote inside
// them. Returns null for a quote that never closes. A field may not contain a
// line break.
export function parseCsvLine(line: string): string[] | null {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (line[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && field.trim() === "") {
      field = "";
      quoted = true;
    } else if (char === ",") {
      fields.push(field.trim());
      field = "";
    } else field += char;
  }
  if (quoted) return null;
  fields.push(field.trim());
  return fields;
}

export type SplitCsv = { ok: true; rows: ImportRow[] } | { ok: false; reason: string };

// Checks the whole file before anything is recorded: the header and the size.
// Problems inside a row are reported per row, by the consumer.
export function splitCsv(csv: string): SplitCsv {
  if (new TextEncoder().encode(csv).length > MAX_CSV_BYTES) {
    return { ok: false, reason: "The file is too large. Split it into smaller files." };
  }
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  const header = (parseCsvLine(lines[0] ?? "") ?? []).join(",").toLowerCase();
  if (header !== CSV_HEADER && header !== `${CSV_HEADER},unit_price`) {
    return {
      ok: false,
      reason: `The first line must be exactly "${CSV_HEADER}" (optionally followed by ",unit_price").`,
    };
  }
  // The row number is the line number in the file, so the user can find it.
  const rows = lines.slice(1).flatMap((line, i) => (line.trim() === "" ? [] : [{ row: i + 2, line }]));
  if (rows.length === 0) return { ok: false, reason: "The file has a header but no rows." };
  if (rows.length > MAX_IMPORT_ROWS) {
    return { ok: false, reason: `The file has ${rows.length} rows; the limit is ${MAX_IMPORT_ROWS}. Split it.` };
  }
  const long = rows.find((r) => r.line.length > MAX_LINE_CHARS);
  if (long) return { ok: false, reason: `Line ${long.row} is longer than ${MAX_LINE_CHARS} characters.` };
  return { ok: true, rows };
}

interface ParsedRow {
  row: number;
  date: string;
  customer: string;
  product: string;
  quantity: number;
  unitPrice: string | null;
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

// A row's fields, or why they can't be used.
export function parseRow({ row, line }: ImportRow, today: string): ParsedRow | { row: number; reason: string } {
  const fields = parseCsvLine(line);
  const bad = (reason: string) => ({ row, reason });
  if (!fields || fields.length < 4 || fields.length > 5) return bad("Expected 4 or 5 comma-separated values.");
  const [date, customer, product, quantity, unitPrice = ""] = fields as [string, string, string, string, string?];
  if (!z.iso.date().safeParse(date).success) return bad(`"${short(date)}" is not a date as YYYY-MM-DD.`);
  if (date > today) return bad(`The date ${date} is in the future.`);
  if (!customer || !product) return bad("The customer and the product are required.");
  if (!/^\d{1,5}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > 10_000) {
    return bad(`"${short(quantity)}" is not a quantity from 1 to 10000.`);
  }
  if (unitPrice !== "" && !/^\d{1,8}(\.\d{1,2})?$/.test(unitPrice)) {
    return bad(`"${short(unitPrice)}" is not a price such as 160 or 159.50.`);
  }
  return { row, date, customer, product, quantity: Number(quantity), unitPrice: unitPrice || null };
}

export const IMPORT_SQL = {
  insert: `
    INSERT INTO sales.imports (org_id, import_id, created_by, total_rows)
    VALUES ($1, $2, $3, $4)`,
  // The import, only if this user of this company started it.
  find: `
    SELECT stopped_reason FROM sales.imports
    WHERE org_id = $1 AND import_id = $2 AND created_by = $3`,
  stop: `
    UPDATE sales.imports SET stopped_reason = $3
    WHERE org_id = $1 AND import_id = $2 AND stopped_reason IS NULL`,
  customers: `
    SELECT customer_id, lower(name) AS name, lower(email) AS email
    FROM sales.customers
    WHERE org_id = $1 AND (lower(name) = ANY ($2::text[]) OR lower(email) = ANY ($2::text[]))`,
  // One statement: claim the row numbers, then create orders only for the rows
  // that were claimed now. A message delivered again claims nothing.
  done: `
    WITH input AS (
      SELECT * FROM jsonb_to_recordset($3::jsonb)
        AS x (row_number int, order_number text, order_date date, customer_id int,
              product_id int, quantity int, unit_price numeric(10,2))
    ), claimed AS (
      INSERT INTO sales.import_rows (org_id, import_id, row_number, status)
      SELECT $1, $2, row_number, 'done' FROM input
      ON CONFLICT DO NOTHING
      RETURNING row_number
    ), new_orders AS (
      INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
      SELECT $1, i.order_number, i.customer_id, i.order_date
      FROM input AS i JOIN claimed AS c ON c.row_number = i.row_number
      RETURNING order_id, order_number
    )
    INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT $1, o.order_id, i.product_id, i.quantity, i.unit_price
    FROM new_orders AS o JOIN input AS i ON i.order_number = o.order_number`,
  failed: `
    INSERT INTO sales.import_rows (org_id, import_id, row_number, status, reason)
    SELECT $1, $2, x.row_number, 'failed', x.reason
    FROM jsonb_to_recordset($3::jsonb) AS x (row_number int, reason text)
    ON CONFLICT DO NOTHING`,
  status: `
    SELECT i.import_id, i.total_rows, i.stopped_reason, i.created_at,
           count(r.row_number) FILTER (WHERE r.status = 'done')::int AS done,
           count(r.row_number) FILTER (WHERE r.status = 'failed')::int AS failed
    FROM sales.imports AS i
    LEFT JOIN sales.import_rows AS r ON r.org_id = i.org_id AND r.import_id = i.import_id
    WHERE i.org_id = $1 AND i.created_by = $2 AND ($3::uuid IS NULL OR i.import_id = $3::uuid)
    GROUP BY i.org_id, i.import_id
    ORDER BY i.created_at DESC
    LIMIT 1`,
  failures: `
    SELECT row_number AS row, reason FROM sales.import_rows
    WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
    ORDER BY row_number
    LIMIT $3`,
};

// IMP-3F9A1C2B7D4E-17: fixed by the import and the row, so even without the
// claim above the database's UNIQUE (org_id, order_number) refuses a repeat.
function orderNumber(importId: string, row: number): string {
  return `IMP-${importId.replace(/-/g, "").slice(0, 12).toUpperCase()}-${row}`;
}

// Write one message's rows. Runs inside forTenant: all of it, or none.
export async function importRows(
  db: Client,
  orgId: string,
  importId: string,
  rows: ImportRow[],
  today: string,
): Promise<void> {
  const failed: { row_number: number; reason: string }[] = [];
  const parsed: ParsedRow[] = [];
  for (const raw of rows) {
    const row = parseRow(raw, today);
    if ("reason" in row) failed.push({ row_number: row.row, reason: row.reason });
    else parsed.push(row);
  }

  const customers = (
    await db.query<{ customer_id: number; name: string; email: string | null }>(IMPORT_SQL.customers, [
      orgId,
      parsed.map((r) => r.customer.toLowerCase()),
    ])
  ).rows;
  const products = (
    await db.query<{ product_id: number; name: string; list_price: string }>(CREATE_ORDER_SQL.products, [
      orgId,
      parsed.map((r) => r.product.toLowerCase()),
    ])
  ).rows;

  const done = [];
  for (const r of parsed) {
    const name = r.customer.toLowerCase();
    const buyers = customers.filter((c) => c.name === name || c.email === name);
    const matches = products.filter((p) => p.name.toLowerCase() === r.product.toLowerCase());
    // The same words whether it doesn't exist or is another company's.
    const reason =
      buyers.length === 0
        ? `No customer named "${short(r.customer)}" in your company.`
        : buyers.length > 1
          ? `Several customers are named "${short(r.customer)}"; use the email.`
          : matches.length === 0
            ? `No product named "${short(r.product)}" in your catalog.`
            : matches.length > 1
              ? `Several products match "${short(r.product)}".`
              : null;
    if (reason) {
      failed.push({ row_number: r.row, reason });
      continue;
    }
    done.push({
      row_number: r.row,
      order_number: orderNumber(importId, r.row),
      order_date: r.date,
      customer_id: buyers[0]!.customer_id,
      product_id: matches[0]!.product_id,
      quantity: r.quantity,
      unit_price: r.unitPrice ?? matches[0]!.list_price,
    });
  }

  if (done.length > 0) await db.query(IMPORT_SQL.done, [orgId, importId, JSON.stringify(done)]);
  if (failed.length > 0) await db.query(IMPORT_SQL.failed, [orgId, importId, JSON.stringify(failed)]);
}
