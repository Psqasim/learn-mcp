-- 0002: FIRST NORMAL FORM (1NF)
--
-- Rule: every cell holds ONE value, every column has one type, and each row
-- can be identified by a key.
--
-- What breaks it in staging.flat_sales:
--   * product_name, product_category, unit_price and quantity sometimes hold
--     a list ("Sugar 1kg, Tea 450g" with "160.00, 980.00" and "4, 2"),
--   * every column is text, so a price or a date can't be checked,
--   * there is no key: only a row number.
--
-- Fix: split each list into one row per product (the n-th product goes with
-- the n-th category, price and quantity), give each column its real type, and
-- use the key (org_id, order_number, product_name): one row per product per
-- order. The customer and product details are still repeated on every row;
-- that is what 2NF fixes next.

CREATE TABLE staging.order_lines_1nf (
  org_id           text          NOT NULL,
  order_number     text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity         integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, product_name)
);

INSERT INTO staging.order_lines_1nf
SELECT f.org_id,
       f.order_number,
       f.order_date::date,
       f.customer_name,
       f.customer_email,
       f.customer_city,
       trim(item.product_name),
       trim(item.product_category),
       trim(item.unit_price)::numeric(10,2),
       trim(item.quantity)::integer
FROM staging.flat_sales AS f
-- unnest() over four lists at once walks them side by side: 1st with 1st, 2nd with 2nd.
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.product_category, ','),
  string_to_array(f.unit_price, ','),
  string_to_array(f.quantity, ',')
) AS item(product_name, product_category, unit_price, quantity);
