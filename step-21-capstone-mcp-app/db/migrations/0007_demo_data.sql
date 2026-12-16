-- A demo company ('demo') with a small stockroom, and a function that copies it
-- to a real company, so a signed-in account has something to ask about.
-- Run by the owner's seed script (or the tests); never by the connector.
--
-- 12 products from 3 suppliers. Five are at or below their reorder point, so
-- "what should I reorder?" has an answer. Stock comes from movements: one
-- receipt in September and three sales (September, October, November).

INSERT INTO inventory.categories (org_id, name) VALUES
  ('demo', 'Grocery'), ('demo', 'Household'), ('demo', 'Personal care'), ('demo', 'Beverages');

INSERT INTO inventory.suppliers (org_id, name, email, lead_time_days, payment_terms, return_policy) VALUES
  ('demo', 'Al-Noor Traders', 'orders@alnoor.example', 5,
   'Net 30 days from delivery. Delivery is free for orders of 50,000 or more; below that a flat 1,500 is added.',
   'Damaged or short deliveries can be returned within 7 days for credit against the next order.'),
  ('demo', 'Karachi Wholesale Foods', 'sales@kwfoods.example', 3,
   'Net 15 days. A 2 percent discount applies when an invoice is paid within 7 days.',
   'Perishable goods are not returnable. Other goods may be returned unopened within 14 days.'),
  ('demo', 'CleanCo Supplies', 'accounts@cleanco.example', 7,
   'Prepaid. Orders over 100,000 get a 3 percent discount.',
   'Returns accepted within 10 days if the seal is unbroken; a 10 percent restocking fee applies.');

INSERT INTO inventory.products (org_id, sku, name, category_id, supplier_id, unit_cost, reorder_point, reorder_qty)
SELECT 'demo', v.sku, v.name, c.category_id, s.supplier_id, v.cost, v.rp, v.rq
FROM (VALUES
  ('GR-001', 'Basmati Rice 5kg',      'Grocery',       'Al-Noor Traders',        1200.00,  40, 100),
  ('GR-002', 'Sugar 1kg',             'Grocery',       'Karachi Wholesale Foods', 140.00, 100, 300),
  ('GR-003', 'Cooking Oil 5L',        'Grocery',       'Karachi Wholesale Foods',2100.00,  30,  60),
  ('GR-004', 'Tea 450g',              'Grocery',       'Al-Noor Traders',         650.00,  50, 100),
  ('GR-005', 'Wheat Flour 10kg',      'Grocery',       'Al-Noor Traders',        1500.00,  40,  80),
  ('GR-006', 'Lentils 1kg',           'Grocery',       'Karachi Wholesale Foods', 320.00,  60, 120),
  ('HH-001', 'Detergent 1kg',         'Household',     'CleanCo Supplies',        420.00,  50, 100),
  ('HH-002', 'Dish Soap 500ml',       'Household',     'CleanCo Supplies',        180.00,  80, 200),
  ('HH-003', 'Shampoo 400ml',         'Personal care', 'CleanCo Supplies',        520.00,  40,  80),
  ('PC-001', 'Toothpaste 150g',       'Personal care', 'CleanCo Supplies',        210.00,  60, 150),
  ('BV-001', 'Mineral Water 1.5L x6', 'Beverages',     'Karachi Wholesale Foods', 360.00,  80, 200),
  ('BV-002', 'Orange Juice 1L',       'Beverages',     'Al-Noor Traders',         280.00,  50, 100)
) AS v(sku, name, cat, sup, cost, rp, rq)
JOIN inventory.categories c ON c.org_id = 'demo' AND c.name = v.cat
JOIN inventory.suppliers  s ON s.org_id = 'demo' AND s.name = v.sup;

-- on hand now, and how many were sold in total (a third in each of three months)
WITH stock(sku, on_hand, sold) AS (VALUES
  ('GR-001', 25, 150), ('GR-002', 220, 480), ('GR-003', 12, 90), ('GR-004', 70, 150),
  ('GR-005', 55, 120), ('GR-006', 40, 180), ('HH-001', 90, 150), ('HH-002', 150, 300),
  ('HH-003', 35, 120), ('PC-001', 120, 240), ('BV-001', 60, 270), ('BV-002', 80, 150))
INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, reference, created_by, created_at)
SELECT 'demo', p.product_id, s.on_hand + s.sold, 'receipt', 'opening stock', 'demo-seed', timestamptz '2026-09-01 09:00+00'
FROM stock s JOIN inventory.products p ON p.org_id = 'demo' AND p.sku = s.sku;

WITH stock(sku, sold) AS (VALUES
  ('GR-001', 150), ('GR-002', 480), ('GR-003', 90), ('GR-004', 150), ('GR-005', 120), ('GR-006', 180),
  ('HH-001', 150), ('HH-002', 300), ('HH-003', 120), ('PC-001', 240), ('BV-001', 270), ('BV-002', 150)),
months(at) AS (VALUES (timestamptz '2026-09-20 12:00+00'), (timestamptz '2026-10-20 12:00+00'), (timestamptz '2026-11-20 12:00+00'))
INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, reference, created_by, created_at)
SELECT 'demo', p.product_id, -(s.sold / 3), 'sale', 'shop sales', 'demo-seed', m.at
FROM stock s CROSS JOIN months m JOIN inventory.products p ON p.org_id = 'demo' AND p.sku = s.sku;

INSERT INTO inventory.purchase_orders (org_id, po_number, supplier_id, status, note, created_by, created_at, approved_by, approved_at, received_at)
SELECT 'demo', v.num, s.supplier_id, v.status, v.note, 'demo-seed', v.created, v.approved_by, v.approved, v.received
FROM (VALUES
  ('PO-DEMO-1', 'Al-Noor Traders',        'received',  'Autumn restock',          timestamptz '2026-10-01 10:00+00', 'demo-manager', timestamptz '2026-10-01 11:00+00', timestamptz '2026-10-06 09:00+00'),
  ('PO-DEMO-2', 'Karachi Wholesale Foods', 'approved',  'Sugar and oil for Eid',   timestamptz '2026-11-25 10:00+00', 'demo-manager', timestamptz '2026-11-25 12:00+00', NULL::timestamptz),
  ('PO-DEMO-3', 'CleanCo Supplies',        'draft',     'Household top-up',        timestamptz '2026-11-28 10:00+00', NULL,           NULL::timestamptz,                    NULL::timestamptz),
  ('PO-DEMO-4', 'Al-Noor Traders',        'cancelled', 'Flour: found a cheaper source', timestamptz '2026-11-10 10:00+00', NULL,       NULL::timestamptz,                    NULL::timestamptz)
) AS v(num, sup, status, note, created, approved_by, approved, received)
JOIN inventory.suppliers s ON s.org_id = 'demo' AND s.name = v.sup;

INSERT INTO inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost)
SELECT 'demo', po.po_id, v.line, p.product_id, v.qty, p.unit_cost
FROM (VALUES
  ('PO-DEMO-1', 1, 'GR-001', 100), ('PO-DEMO-1', 2, 'GR-004', 100),
  ('PO-DEMO-2', 1, 'GR-002', 300), ('PO-DEMO-2', 2, 'GR-003',  60),
  ('PO-DEMO-3', 1, 'HH-001', 100), ('PO-DEMO-3', 2, 'HH-003',  80),
  ('PO-DEMO-4', 1, 'GR-005',  80)
) AS v(num, line, sku, qty)
JOIN inventory.purchase_orders po ON po.org_id = 'demo' AND po.po_number = v.num
JOIN inventory.products p ON p.org_id = 'demo' AND p.sku = v.sku;

-- Copy the demo company to another one. Running it twice adds nothing.
CREATE FUNCTION inventory.copy_demo_to(p_org text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_org IS NULL OR p_org = '' OR p_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_to needs a company id other than demo';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory.products WHERE org_id = p_org) THEN
    RETURN;
  END IF;

  INSERT INTO inventory.categories (org_id, name)
    SELECT p_org, name FROM inventory.categories WHERE org_id = 'demo';
  INSERT INTO inventory.suppliers (org_id, name, email, lead_time_days, payment_terms, return_policy)
    SELECT p_org, name, email, lead_time_days, payment_terms, return_policy FROM inventory.suppliers WHERE org_id = 'demo';

  INSERT INTO inventory.products (org_id, sku, name, category_id, supplier_id, unit_cost, reorder_point, reorder_qty)
    SELECT p_org, p.sku, p.name, c2.category_id, s2.supplier_id, p.unit_cost, p.reorder_point, p.reorder_qty
    FROM inventory.products p
    JOIN inventory.categories c ON c.org_id = 'demo' AND c.category_id = p.category_id
    JOIN inventory.categories c2 ON c2.org_id = p_org AND c2.name = c.name
    JOIN inventory.suppliers s ON s.org_id = 'demo' AND s.supplier_id = p.supplier_id
    JOIN inventory.suppliers s2 ON s2.org_id = p_org AND s2.name = s.name
    WHERE p.org_id = 'demo';

  INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, reference, note, created_by, created_at)
    SELECT p_org, p2.product_id, m.quantity, m.kind, m.reference, m.note, m.created_by, m.created_at
    FROM inventory.stock_movements m
    JOIN inventory.products p ON p.org_id = 'demo' AND p.product_id = m.product_id
    JOIN inventory.products p2 ON p2.org_id = p_org AND p2.sku = p.sku
    WHERE m.org_id = 'demo';

  INSERT INTO inventory.purchase_orders (org_id, po_number, supplier_id, status, note, created_by, created_at, approved_by, approved_at, received_at)
    SELECT p_org, po.po_number, s2.supplier_id, po.status, po.note, po.created_by, po.created_at, po.approved_by, po.approved_at, po.received_at
    FROM inventory.purchase_orders po
    JOIN inventory.suppliers s ON s.org_id = 'demo' AND s.supplier_id = po.supplier_id
    JOIN inventory.suppliers s2 ON s2.org_id = p_org AND s2.name = s.name
    WHERE po.org_id = 'demo';

  INSERT INTO inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost)
    SELECT p_org, po2.po_id, l.line_no, p2.product_id, l.quantity, l.unit_cost
    FROM inventory.purchase_order_lines l
    JOIN inventory.purchase_orders po ON po.org_id = 'demo' AND po.po_id = l.po_id
    JOIN inventory.purchase_orders po2 ON po2.org_id = p_org AND po2.po_number = po.po_number
    JOIN inventory.products p ON p.org_id = 'demo' AND p.product_id = l.product_id
    JOIN inventory.products p2 ON p2.org_id = p_org AND p2.sku = p.sku
    WHERE l.org_id = 'demo';
END
$$;

-- Executable by the owner's scripts only.
REVOKE EXECUTE ON FUNCTION inventory.copy_demo_to(text) FROM PUBLIC;
