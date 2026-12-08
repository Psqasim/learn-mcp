-- 0001: the messy spreadsheet, loaded as it arrives.
--
-- A year of sales for the demo company, exported from a spreadsheet: one row
-- per order line, and every row repeats the customer's details and the
-- product's details. Like most spreadsheet exports, every column arrives as
-- text. This table is deliberately badly designed; the next migrations
-- normalize it (1NF, 2NF, 3NF) into the `sales` schema.

CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  row_id           serial PRIMARY KEY, -- only a row number: the sheet itself has no key
  org_id           text NOT NULL,      -- the company that owns this sheet
  order_number     text NOT NULL,
  order_date       text NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  product_name     text NOT NULL,      -- sometimes several products in one cell
  product_category text NOT NULL,
  unit_price       text NOT NULL,
  quantity         text NOT NULL
);

-- Eight shops that buy from the demo distributor, ten products in four
-- categories, December 2025 to November 2026. The numbers come from fixed
-- arithmetic (no random()), so every database gets exactly the same rows.
--
-- Three problems are built in on purpose, as real spreadsheets have them:
--   * Bilal Traders appears with two cities (Lahore and Gujranwala).
--   * Tea 450g appears in two categories ("Beverages" and "Beverage").
--   * Basmati Rice 5kg costs 1450.00 until May 2026 and 1550.00 from June.
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
SELECT
  'demo',
  format('SO-%s-%s%s', to_char(o.order_date, 'YYMM'), lpad(c.id::text, 2, '0'), o.k),
  to_char(o.order_date, 'YYYY-MM-DD'),
  c.name,
  c.email,
  CASE WHEN c.id = 2 AND o.k = 2 THEN 'Gujranwala' ELSE c.city END,
  p.name,
  CASE WHEN p.id = 4 AND o.m % 3 = 0 THEN 'Beverage' ELSE p.category END,
  CASE WHEN p.id = 1 AND o.m >= 6 THEN '1550.00' ELSE to_char(p.price, 'FM99990.00') END,
  (1 + (c.id + o.m + l.line) % 5)::text
FROM (VALUES
    (1, 'Ali General Store', 'orders@ali-general.example', 'Karachi'),
    (2, 'Bilal Traders',     'buying@bilal-traders.example', 'Lahore'),
    (3, 'Crescent Mart',     'store@crescent-mart.example', 'Islamabad'),
    (4, 'Dua Supermarket',   'purchase@dua-super.example', 'Karachi'),
    (5, 'Evergreen Retail',  'orders@evergreen.example', 'Faisalabad'),
    (6, 'Fatima Kiryana',    'fatima@kiryana.example', 'Multan'),
    (7, 'Gulshan Grocers',   'orders@gulshan-grocers.example', 'Karachi'),
    (8, 'Hamza Wholesale',   'sales@hamza-wholesale.example', 'Peshawar')
  ) AS c(id, name, email, city)
CROSS JOIN LATERAL (
  -- One or two orders a month for each shop.
  SELECT m, k,
         (date '2025-12-01' + make_interval(months => m, days => (c.id * 7 + k * 11) % 27))::date AS order_date
  FROM generate_series(0, 11) AS m, generate_series(1, 2) AS k
  WHERE k <= 1 + (c.id + m) % 2
) AS o
CROSS JOIN LATERAL (
  -- One to three lines per order.
  SELECT line FROM generate_series(1, 3) AS line
  WHERE line <= 1 + (c.id + o.m + o.k) % 3
) AS l
JOIN (VALUES
    (1,  'Basmati Rice 5kg',      'Grocery',       1450.00),
    (2,  'Cooking Oil 1L',        'Grocery',        620.00),
    (3,  'Sugar 1kg',             'Grocery',        160.00),
    (4,  'Tea 450g',              'Beverages',      980.00),
    (5,  'Mineral Water 1.5L',    'Beverages',       90.00),
    (6,  'Soap Bar',              'Personal Care',  110.00),
    (7,  'Shampoo 200ml',         'Personal Care',  420.00),
    (8,  'Detergent 1kg',         'Household',      540.00),
    (9,  'Dish Wash 500ml',       'Household',      260.00),
    (10, 'Biscuits Family Pack',  'Snacks',         350.00)
  ) AS p(id, name, category, price)
  ON p.id = (c.id * 3 + o.m * 5 + o.k * 7 + l.line * 2) % 10 + 1;

-- Rows typed in by hand, the way they really arrive:
--   * three rows that squeeze several products into one cell (breaks 1NF),
--   * one shop, Iqbal Store, that has bought only once.
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
VALUES
  ('demo', 'SO-2603-91', '2026-03-14', 'Crescent Mart', 'store@crescent-mart.example', 'Islamabad',
   'Sugar 1kg, Tea 450g', 'Grocery, Beverages', '160.00, 980.00', '4, 2'),
  ('demo', 'SO-2607-92', '2026-07-09', 'Dua Supermarket', 'purchase@dua-super.example', 'Karachi',
   'Soap Bar, Shampoo 200ml, Detergent 1kg', 'Personal Care, Personal Care, Household', '110.00, 420.00, 540.00', '10, 3, 2'),
  ('demo', 'SO-2610-93', '2026-10-21', 'Hamza Wholesale', 'sales@hamza-wholesale.example', 'Peshawar',
   'Cooking Oil 1L, Biscuits Family Pack', 'Grocery, Snacks', '620.00, 350.00', '6, 5'),
  ('demo', 'SO-2609-94', '2026-09-02', 'Iqbal Store', 'iqbal@iqbal-store.example', 'Quetta',
   'Mineral Water 1.5L', 'Beverages', '90.00', '12');
