-- Stockroom Inventory (step 21): the business tables, in third normal form.
--
-- Every table starts with org_id: the company a row belongs to. Foreign keys
-- include org_id, so a row can only point at rows of its own company. Stock on
-- hand is NOT stored: it is the sum of a product's movements, so it can never
-- disagree with them (storing it would repeat a fact the movements already hold).
CREATE SCHEMA inventory;

CREATE TABLE inventory.categories (
  org_id      text NOT NULL CHECK (org_id <> ''),
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE inventory.suppliers (
  org_id         text NOT NULL CHECK (org_id <> ''),
  supplier_id    integer GENERATED ALWAYS AS IDENTITY,
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email          text NOT NULL DEFAULT '' CHECK (length(email) <= 254),
  lead_time_days integer NOT NULL CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms  text NOT NULL DEFAULT '' CHECK (length(payment_terms) <= 1000),
  return_policy  text NOT NULL DEFAULT '' CHECK (length(return_policy) <= 1000),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (org_id, name)
);

CREATE TABLE inventory.products (
  org_id        text NOT NULL CHECK (org_id <> ''),
  product_id    integer GENERATED ALWAYS AS IDENTITY,
  sku           text NOT NULL CHECK (sku ~ '^[A-Za-z0-9_-]{1,32}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  category_id   integer NOT NULL,
  supplier_id   integer NOT NULL,
  unit_cost     numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  reorder_point integer NOT NULL CHECK (reorder_point >= 0),
  reorder_qty   integer NOT NULL CHECK (reorder_qty > 0),
  active        boolean NOT NULL DEFAULT true,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES inventory.categories (org_id, category_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers (org_id, supplier_id)
);
CREATE INDEX products_by_supplier ON inventory.products (org_id, supplier_id);

-- One row per change to the stock. A receipt adds, a sale removes, an
-- adjustment corrects either way (a count, a breakage).
CREATE TABLE inventory.stock_movements (
  org_id      text NOT NULL CHECK (org_id <> ''),
  movement_id bigint GENERATED ALWAYS AS IDENTITY,
  product_id  integer NOT NULL,
  quantity    integer NOT NULL CHECK (quantity <> 0 AND abs(quantity) <= 1000000),
  kind        text NOT NULL CHECK (kind IN ('receipt', 'sale', 'adjustment')),
  reference   text NOT NULL DEFAULT '' CHECK (length(reference) <= 40),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id),
  -- Receipts add and sales remove; only an adjustment may go either way.
  CHECK ((kind = 'receipt' AND quantity > 0) OR (kind = 'sale' AND quantity < 0) OR kind = 'adjustment')
);
CREATE INDEX movements_by_product ON inventory.stock_movements (org_id, product_id, created_at DESC);

CREATE TABLE inventory.purchase_orders (
  org_id      text NOT NULL CHECK (org_id <> ''),
  po_id       integer GENERATED ALWAYS AS IDENTITY,
  po_number   text NOT NULL CHECK (po_number ~ '^[A-Za-z0-9_-]{1,40}$'),
  supplier_id integer NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'received', 'cancelled')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by text,
  approved_at timestamptz,
  received_at timestamptz,
  PRIMARY KEY (org_id, po_id),
  UNIQUE (org_id, po_number),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers (org_id, supplier_id)
);
CREATE INDEX purchase_orders_by_status ON inventory.purchase_orders (org_id, status, created_at DESC);

-- unit_cost is the price on the day of the order: a fact about the order, not
-- a copy of the product's current cost.
CREATE TABLE inventory.purchase_order_lines (
  org_id     text NOT NULL CHECK (org_id <> ''),
  po_id      integer NOT NULL,
  line_no    integer NOT NULL CHECK (line_no > 0),
  product_id integer NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  unit_cost  numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, line_no),
  UNIQUE (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES inventory.purchase_orders (org_id, po_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id)
);
