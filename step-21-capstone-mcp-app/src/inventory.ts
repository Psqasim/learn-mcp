// Stockroom Inventory: every query and rule for products, stock, suppliers and
// purchase orders. Each query names the company itself ($1 = org_id) AND runs
// under row-level security (src/db.ts): a forgotten filter would still see
// nothing, and test/query-check.test.ts runs each query as the table owner,
// where only our own filter protects it.
//
// Stock on hand is never stored. It is the sum of a product's movements.
import type { Client } from "pg";

export type Row = Record<string, string | number | boolean | null>;

// A rule of the business said no: the message tells the model what to do next.
export class InventoryRejected extends Error {
  override name = "InventoryRejected";
}

export const MOVEMENT_KINDS = ["receipt", "sale", "adjustment"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];
export const PO_STATUSES = ["draft", "approved", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

// Escapes % and _ so a person's search text matches itself, not a pattern.
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, "\\$&")}%`;
}

export const INVENTORY_SQL = {
  // Stock levels: on hand (sum of movements) and on order (approved purchase
  // orders not yet received). $6 is the low-stock percentage (settings).
  levels: `
    SELECT p.sku, p.name, c.name AS category, s.name AS supplier, p.unit_cost::text AS unit_cost,
           p.reorder_point, p.reorder_qty,
           coalesce(sum(m.quantity), 0)::int AS on_hand,
           coalesce((SELECT sum(l.quantity) FROM inventory.purchase_order_lines l
                       JOIN inventory.purchase_orders po ON po.org_id = l.org_id AND po.po_id = l.po_id
                      WHERE l.org_id = p.org_id AND l.product_id = p.product_id AND po.status = 'approved'), 0)::int AS on_order,
           coalesce(sum(m.quantity), 0) <= p.reorder_point * $6::int / 100.0 AS low
      FROM inventory.products p
      JOIN inventory.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      JOIN inventory.suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
      LEFT JOIN inventory.stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id
     WHERE p.org_id = $1 AND p.active
       AND ($2::text IS NULL OR lower(c.name) = lower($2))
       AND ($3::text IS NULL OR lower(s.name) = lower($3))
       AND ($4::text IS NULL OR p.name ILIKE $4 OR p.sku ILIKE $4)
     GROUP BY p.org_id, p.product_id, c.name, s.name
    HAVING (NOT $5::boolean OR coalesce(sum(m.quantity), 0) <= p.reorder_point * $6::int / 100.0)
     ORDER BY (coalesce(sum(m.quantity), 0) - p.reorder_point), p.name
     LIMIT $7 OFFSET $8`,
  product: `
    SELECT p.product_id, p.sku, p.name, p.active, c.name AS category, s.name AS supplier,
           p.unit_cost::text AS unit_cost, p.reorder_point, p.reorder_qty
      FROM inventory.products p
      JOIN inventory.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      JOIN inventory.suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
     WHERE p.org_id = $1 AND lower(p.sku) = lower($2)`,
  // FOR UPDATE: two movements for the same product queue up, so the stock can't
  // go below zero because both looked at the same number.
  lockProduct: `SELECT product_id, name, active FROM inventory.products WHERE org_id = $1 AND lower(sku) = lower($2) FOR UPDATE`,
  onHand: `SELECT coalesce(sum(quantity), 0)::int AS on_hand FROM inventory.stock_movements WHERE org_id = $1 AND product_id = $2`,
  addMovement: `
    INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, reference, note, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING created_at`,
  recentMovements: `
    SELECT m.created_at, m.kind, m.quantity, m.reference, m.note
      FROM inventory.stock_movements m JOIN inventory.products p ON p.org_id = m.org_id AND p.product_id = m.product_id
     WHERE m.org_id = $1 AND lower(p.sku) = lower($2) ORDER BY m.created_at DESC, m.movement_id DESC LIMIT $3`,
  updateRules: `
    UPDATE inventory.products SET reorder_point = coalesce($3, reorder_point), reorder_qty = coalesce($4, reorder_qty),
           unit_cost = coalesce($5, unit_cost)
     WHERE org_id = $1 AND lower(sku) = lower($2)
 RETURNING sku, name, reorder_point, reorder_qty, unit_cost::text AS unit_cost`,
  suppliers: `
    SELECT s.name, s.email, s.lead_time_days, s.payment_terms, s.return_policy,
           (SELECT count(*) FROM inventory.products p WHERE p.org_id = s.org_id AND p.supplier_id = s.supplier_id AND p.active)::int AS products
      FROM inventory.suppliers s WHERE s.org_id = $1 ORDER BY s.name`,
  supplierByName: `SELECT supplier_id, name FROM inventory.suppliers WHERE org_id = $1 AND lower(name) = lower($2)`,
  productsBySkus: `
    SELECT p.product_id, p.sku, p.name, p.active, p.unit_cost::text AS unit_cost, s.name AS supplier
      FROM inventory.products p JOIN inventory.suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
     WHERE p.org_id = $1 AND lower(p.sku) = ANY ($2::text[])`,
  addPo: `
    INSERT INTO inventory.purchase_orders (org_id, po_number, supplier_id, note, created_by)
    VALUES ($1, $2, $3, $4, $5) RETURNING po_id`,
  addPoLine: `
    INSERT INTO inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost)
    VALUES ($1, $2, $3, $4, $5, $6)`,
  po: `
    SELECT po.po_id, po.po_number, po.status, po.note, s.name AS supplier, s.lead_time_days,
           po.created_at, po.approved_at, po.received_at,
           (SELECT coalesce(sum(l.quantity * l.unit_cost), 0)::text FROM inventory.purchase_order_lines l
             WHERE l.org_id = po.org_id AND l.po_id = po.po_id) AS total
      FROM inventory.purchase_orders po JOIN inventory.suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
     WHERE po.org_id = $1 AND upper(po.po_number) = upper($2)`,
  poLock: `
    SELECT po_id, po_number, status FROM inventory.purchase_orders
     WHERE org_id = $1 AND upper(po_number) = upper($2) FOR UPDATE`,
  poLines: `
    SELECT l.line_no, p.sku, p.name, l.quantity, l.unit_cost::text AS unit_cost, (l.quantity * l.unit_cost)::text AS line_total
      FROM inventory.purchase_order_lines l JOIN inventory.products p ON p.org_id = l.org_id AND p.product_id = l.product_id
     WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY l.line_no`,
  poList: `
    SELECT po.po_number, po.status, s.name AS supplier, po.created_at,
           (SELECT coalesce(sum(l.quantity * l.unit_cost), 0)::text FROM inventory.purchase_order_lines l
             WHERE l.org_id = po.org_id AND l.po_id = po.po_id) AS total
      FROM inventory.purchase_orders po JOIN inventory.suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
     WHERE po.org_id = $1 AND ($2::text IS NULL OR po.status = $2)
     ORDER BY po.created_at DESC, po.po_id DESC LIMIT $3`,
  poApprove: `UPDATE inventory.purchase_orders SET status = 'approved', approved_by = $3, approved_at = now() WHERE org_id = $1 AND po_id = $2`,
  poCancel: `UPDATE inventory.purchase_orders SET status = 'cancelled' WHERE org_id = $1 AND po_id = $2`,
  poReceive: `UPDATE inventory.purchase_orders SET status = 'received', received_at = now() WHERE org_id = $1 AND po_id = $2`,
  poReceiptMovements: `
    INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, reference, note, created_by)
    SELECT l.org_id, l.product_id, l.quantity, 'receipt', $3, 'Received purchase order', $4
      FROM inventory.purchase_order_lines l WHERE l.org_id = $1 AND l.po_id = $2`,
  // The dashboard's numbers, each one query.
  kpis: `
    WITH stock AS (
      SELECT p.product_id, p.unit_cost, p.reorder_point, coalesce(sum(m.quantity), 0) AS on_hand
        FROM inventory.products p LEFT JOIN inventory.stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id
       WHERE p.org_id = $1 AND p.active GROUP BY p.product_id, p.unit_cost, p.reorder_point)
    SELECT (SELECT count(*) FROM stock)::int AS products,
           (SELECT coalesce(sum(on_hand * unit_cost), 0)::text FROM stock) AS stock_value,
           (SELECT count(*) FROM stock WHERE on_hand <= reorder_point * $2::int / 100.0)::int AS low_stock,
           (SELECT count(*) FROM stock WHERE on_hand <= 0)::int AS out_of_stock`,
  poSummary: `
    SELECT po.status, count(*)::int AS orders,
           coalesce(sum((SELECT sum(l.quantity * l.unit_cost) FROM inventory.purchase_order_lines l
                          WHERE l.org_id = po.org_id AND l.po_id = po.po_id)), 0)::text AS value
      FROM inventory.purchase_orders po WHERE po.org_id = $1 AND po.status IN ('draft', 'approved') GROUP BY po.status`,
  topMovers: `
    SELECT p.sku, p.name, (-sum(m.quantity))::int AS units_sold
      FROM inventory.stock_movements m JOIN inventory.products p ON p.org_id = m.org_id AND p.product_id = m.product_id
     WHERE m.org_id = $1 AND m.kind = 'sale' AND m.created_at >= now() - ($2::int * interval '1 day')
     GROUP BY p.sku, p.name ORDER BY units_sold DESC, p.name LIMIT 5`,
};

export interface LevelsFilter {
  category?: string;
  supplier?: string;
  search?: string;
  lowOnly: boolean;
  lowPercent: number;
  limit: number;
  offset: number;
}

export interface StockLevel {
  sku: string;
  name: string;
  category: string;
  supplier: string;
  unitCost: string;
  reorderPoint: number;
  reorderQty: number;
  onHand: number;
  onOrder: number;
  low: boolean;
}

export async function stockLevels(
  db: Client,
  orgId: string,
  f: LevelsFilter,
): Promise<{ levels: StockLevel[]; hasMore: boolean }> {
  const { rows } = await db.query(INVENTORY_SQL.levels, [
    orgId,
    f.category ?? null,
    f.supplier ?? null,
    f.search ? likePattern(f.search) : null,
    f.lowOnly,
    f.lowPercent,
    f.limit + 1,
    f.offset,
  ]);
  const levels = rows.slice(0, f.limit).map((r) => ({
    sku: r.sku as string,
    name: r.name as string,
    category: r.category as string,
    supplier: r.supplier as string,
    unitCost: r.unit_cost as string,
    reorderPoint: r.reorder_point as number,
    reorderQty: r.reorder_qty as number,
    onHand: r.on_hand as number,
    onOrder: r.on_order as number,
    low: r.low as boolean,
  }));
  return { levels, hasMore: rows.length > f.limit };
}

export async function getProduct(db: Client, orgId: string, sku: string) {
  const product = (await db.query(INVENTORY_SQL.product, [orgId, sku])).rows[0];
  if (!product) throw new InventoryRejected(`No product with SKU "${sku}" in your company. Call get_stock_levels to see the SKUs.`);
  const onHand = (await db.query(INVENTORY_SQL.onHand, [orgId, product.product_id])).rows[0].on_hand as number;
  const movements = (await db.query(INVENTORY_SQL.recentMovements, [orgId, sku, 10])).rows.map((m) => ({
    at: new Date(m.created_at).toISOString(),
    kind: m.kind as string,
    quantity: m.quantity as number,
    reference: m.reference as string,
    note: m.note as string,
  }));
  return {
    sku: product.sku as string,
    name: product.name as string,
    active: product.active as boolean,
    category: product.category as string,
    supplier: product.supplier as string,
    unitCost: product.unit_cost as string,
    reorderPoint: product.reorder_point as number,
    reorderQty: product.reorder_qty as number,
    onHand,
    movements,
  };
}

export interface MovementInput {
  sku: string;
  kind: MovementKind;
  change: number;
  reference: string;
  note: string;
}

// Adds one movement. Runs inside the caller's transaction (forTenant).
export async function recordMovement(db: Client, orgId: string, userId: string, m: MovementInput) {
  if (m.kind === "receipt" && m.change <= 0) throw new InventoryRejected("A receipt adds stock: give a positive change.");
  if (m.kind === "sale" && m.change >= 0) throw new InventoryRejected("A sale removes stock: give a negative change.");
  const product = (await db.query(INVENTORY_SQL.lockProduct, [orgId, m.sku])).rows[0];
  if (!product) throw new InventoryRejected(`No product with SKU "${m.sku}" in your company. Nothing was recorded.`);
  if (!product.active) throw new InventoryRejected(`Product "${product.name}" is no longer active. Nothing was recorded.`);
  const before = (await db.query(INVENTORY_SQL.onHand, [orgId, product.product_id])).rows[0].on_hand as number;
  if (before + m.change < 0) {
    throw new InventoryRejected(
      `Only ${before} of "${product.name}" are in stock, so a change of ${m.change} would go below zero. Nothing was recorded.`,
    );
  }
  await db.query(INVENTORY_SQL.addMovement, [orgId, product.product_id, m.change, m.kind, m.reference, m.note, userId]);
  return { sku: m.sku.toUpperCase(), name: product.name as string, before, after: before + m.change };
}

export async function updateRules(
  db: Client,
  orgId: string,
  sku: string,
  change: { reorderPoint?: number; reorderQty?: number; unitCost?: number },
) {
  const row = (
    await db.query(INVENTORY_SQL.updateRules, [
      orgId,
      sku,
      change.reorderPoint ?? null,
      change.reorderQty ?? null,
      change.unitCost ?? null,
    ])
  ).rows[0];
  if (!row) throw new InventoryRejected(`No product with SKU "${sku}" in your company. Nothing was changed.`);
  return {
    sku: row.sku as string,
    name: row.name as string,
    reorderPoint: row.reorder_point as number,
    reorderQty: row.reorder_qty as number,
    unitCost: row.unit_cost as string,
  };
}

export async function listSuppliers(db: Client, orgId: string) {
  return (await db.query(INVENTORY_SQL.suppliers, [orgId])).rows.map((r) => ({
    name: r.name as string,
    email: r.email as string,
    leadTimeDays: r.lead_time_days as number,
    paymentTerms: r.payment_terms as string,
    returnPolicy: r.return_policy as string,
    products: r.products as number,
  }));
}

export interface ReorderGroup {
  supplier: string;
  leadTimeDays: number;
  lines: { sku: string; name: string; onHand: number; onOrder: number; reorderPoint: number; suggestedQty: number; unitCost: string }[];
}

// Products at or below their reorder level once what is already on order is
// counted, grouped by supplier, with the quantity each product's rule suggests.
export async function suggestReorders(db: Client, orgId: string, lowPercent: number): Promise<ReorderGroup[]> {
  const { levels } = await stockLevels(db, orgId, { lowOnly: true, lowPercent, limit: 200, offset: 0 });
  const suppliers = await listSuppliers(db, orgId);
  const groups = new Map<string, ReorderGroup>();
  for (const level of levels) {
    // Already ordered enough: don't suggest it twice.
    if (level.onHand + level.onOrder > (level.reorderPoint * lowPercent) / 100) continue;
    const group = groups.get(level.supplier) ?? {
      supplier: level.supplier,
      leadTimeDays: suppliers.find((s) => s.name === level.supplier)?.leadTimeDays ?? 0,
      lines: [],
    };
    group.lines.push({
      sku: level.sku,
      name: level.name,
      onHand: level.onHand,
      onOrder: level.onOrder,
      reorderPoint: level.reorderPoint,
      suggestedQty: level.reorderQty,
      unitCost: level.unitCost,
    });
    groups.set(level.supplier, group);
  }
  return [...groups.values()].sort((a, b) => a.supplier.localeCompare(b.supplier));
}

export interface PoLineInput {
  sku: string;
  quantity: number;
}

export interface PurchaseOrder {
  poNumber: string;
  status: PoStatus;
  supplier: string;
  leadTimeDays: number;
  note: string;
  createdAt: string;
  approvedAt: string | null;
  receivedAt: string | null;
  total: string;
  lines: { lineNo: number; sku: string; name: string; quantity: number; unitCost: string; lineTotal: string }[];
}

function newPoNumber(): string {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const suffix = [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 5).toUpperCase();
  return `PO-${day}-${suffix}`;
}

export async function getPurchaseOrder(db: Client, orgId: string, poNumber: string): Promise<PurchaseOrder> {
  const po = (await db.query(INVENTORY_SQL.po, [orgId, poNumber])).rows[0];
  if (!po) {
    throw new InventoryRejected(`No purchase order "${poNumber}" in your company. Call list_purchase_orders to see the numbers.`);
  }
  const lines = (await db.query(INVENTORY_SQL.poLines, [orgId, po.po_id])).rows.map((l) => ({
    lineNo: l.line_no as number,
    sku: l.sku as string,
    name: l.name as string,
    quantity: l.quantity as number,
    unitCost: l.unit_cost as string,
    lineTotal: l.line_total as string,
  }));
  return {
    poNumber: po.po_number as string,
    status: po.status as PoStatus,
    supplier: po.supplier as string,
    leadTimeDays: po.lead_time_days as number,
    note: po.note as string,
    createdAt: new Date(po.created_at).toISOString(),
    approvedAt: po.approved_at ? new Date(po.approved_at).toISOString() : null,
    receivedAt: po.received_at ? new Date(po.received_at).toISOString() : null,
    total: po.total as string,
    lines,
  };
}

export async function listPurchaseOrders(db: Client, orgId: string, status: PoStatus | undefined, limit: number) {
  return (await db.query(INVENTORY_SQL.poList, [orgId, status ?? null, limit])).rows.map((r) => ({
    poNumber: r.po_number as string,
    status: r.status as PoStatus,
    supplier: r.supplier as string,
    createdAt: new Date(r.created_at).toISOString(),
    total: r.total as string,
  }));
}

// A draft purchase order for one supplier. Every line must be an active product
// of that supplier, and no product may appear twice.
export async function createPurchaseOrder(
  db: Client,
  orgId: string,
  userId: string,
  input: { supplier: string; lines: PoLineInput[]; note: string },
): Promise<PurchaseOrder> {
  const supplier = (await db.query(INVENTORY_SQL.supplierByName, [orgId, input.supplier])).rows[0];
  if (!supplier) {
    throw new InventoryRejected(`No supplier named "${input.supplier}" in your company. Call list_suppliers to see the names.`);
  }
  const skus = input.lines.map((l) => l.sku.toLowerCase());
  if (new Set(skus).size !== skus.length) throw new InventoryRejected("A product appears twice. Combine the quantities into one line.");
  const found = (await db.query(INVENTORY_SQL.productsBySkus, [orgId, skus])).rows;
  const bySku = new Map(found.map((p) => [(p.sku as string).toLowerCase(), p]));
  for (const line of input.lines) {
    const product = bySku.get(line.sku.toLowerCase());
    if (!product) throw new InventoryRejected(`No product with SKU "${line.sku}". Nothing was created.`);
    if (!product.active) throw new InventoryRejected(`"${product.name}" is no longer active. Nothing was created.`);
    if (product.supplier !== supplier.name) {
      throw new InventoryRejected(
        `"${product.name}" is bought from ${product.supplier}, not ${supplier.name}. Make a separate order for each supplier. Nothing was created.`,
      );
    }
  }
  const poNumber = newPoNumber();
  let poId: number;
  try {
    poId = (await db.query(INVENTORY_SQL.addPo, [orgId, poNumber, supplier.supplier_id, input.note, userId])).rows[0].po_id;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new InventoryRejected("That order number was taken a moment ago. Try again.");
    throw error;
  }
  let lineNo = 1;
  for (const line of input.lines) {
    const product = bySku.get(line.sku.toLowerCase())!;
    await db.query(INVENTORY_SQL.addPoLine, [orgId, poId, lineNo++, product.product_id, line.quantity, product.unit_cost]);
  }
  return getPurchaseOrder(db, orgId, poNumber);
}

type Transition = "approve" | "cancel" | "receive";
const ALLOWED_FROM: Record<Transition, PoStatus[]> = { approve: ["draft"], cancel: ["draft", "approved"], receive: ["approved"] };

// Moves an order along its life: draft -> approved -> received, or cancelled
// from draft or approved. The row is locked first, so two people pressing the
// same button at once change it once.
export async function moveOrder(db: Client, orgId: string, userId: string, poNumber: string, to: Transition) {
  const po = (await db.query(INVENTORY_SQL.poLock, [orgId, poNumber])).rows[0];
  if (!po) throw new InventoryRejected(`No purchase order "${poNumber}" in your company. Call list_purchase_orders to see the numbers.`);
  if (!ALLOWED_FROM[to].includes(po.status)) {
    throw new InventoryRejected(
      `${po.po_number} is ${po.status}, so it can't be ${to === "approve" ? "approved" : to === "cancel" ? "cancelled" : "received"}. Nothing was changed.`,
    );
  }
  if (to === "approve") await db.query(INVENTORY_SQL.poApprove, [orgId, po.po_id, userId]);
  if (to === "cancel") await db.query(INVENTORY_SQL.poCancel, [orgId, po.po_id]);
  if (to === "receive") {
    await db.query(INVENTORY_SQL.poReceive, [orgId, po.po_id]);
    await db.query(INVENTORY_SQL.poReceiptMovements, [orgId, po.po_id, po.po_number, userId]);
  }
  return getPurchaseOrder(db, orgId, poNumber);
}

export const DASHBOARD_DAYS = 30;

export async function dashboard(db: Client, orgId: string, lowPercent: number) {
  const kpi = (await db.query(INVENTORY_SQL.kpis, [orgId, lowPercent])).rows[0];
  const pos = (await db.query(INVENTORY_SQL.poSummary, [orgId])).rows;
  const movers = (await db.query(INVENTORY_SQL.topMovers, [orgId, DASHBOARD_DAYS])).rows;
  const open = (status: string) => pos.find((r) => r.status === status);
  return {
    products: kpi.products as number,
    stockValue: kpi.stock_value as string,
    lowStock: kpi.low_stock as number,
    outOfStock: kpi.out_of_stock as number,
    draftOrders: { orders: (open("draft")?.orders as number) ?? 0, value: (open("draft")?.value as string) ?? "0" },
    approvedOrders: { orders: (open("approved")?.orders as number) ?? 0, value: (open("approved")?.value as string) ?? "0" },
    topMovers: movers.map((m) => ({ sku: m.sku as string, name: m.name as string, unitsSold: m.units_sold as number })),
    days: DASHBOARD_DAYS,
  };
}
