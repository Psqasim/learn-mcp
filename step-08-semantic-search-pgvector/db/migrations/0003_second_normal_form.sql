-- 0003: SECOND NORMAL FORM (2NF)
--
-- Rule: in a table whose key has several columns, every other column must
-- depend on the WHOLE key, not on part of it.
--
-- The 1NF key is (org_id, order_number, product_name). What breaks it:
--   * order_date and the three customer_* columns depend on the order alone
--     (org_id, order_number): they repeat on every line of an order,
--   * product_category depends on the product alone (org_id, product_name):
--     it repeats on every line that sells that product.
--   * unit_price and quantity depend on the whole key (this product on this
--     order), so they stay on the line.
--
-- Fix: move each partial fact to a table keyed by the part it depends on.
-- Storing a fact once forces a decision the flat sheet never had to make:
-- Tea 450g was filed under "Beverages" and "Beverage", and a product can now
-- have only one category, so we keep the value most rows used.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.order_lines_1nf;

CREATE TABLE staging.products_2nf (
  org_id           text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

-- One category per product: the one most rows used (ties: alphabetical).
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, product_category
FROM (
  SELECT org_id, product_name, product_category, count(*) AS uses
  FROM staging.order_lines_1nf
  GROUP BY org_id, product_name, product_category
) AS counted
ORDER BY org_id, product_name, uses DESC, product_category;

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_number text          NOT NULL,
  product_name text          NOT NULL,
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity     integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, product_name),
  FOREIGN KEY (org_id, order_number) REFERENCES staging.orders_2nf (org_id, order_number),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_number, product_name, unit_price, quantity
FROM staging.order_lines_1nf;
