-- 0004: THIRD NORMAL FORM (3NF): the design the server uses, in schema `sales`.
--
-- Rule: no column may depend on another NON-key column. Every fact is stored
-- once, in the table it describes.
--
-- What breaks it in the 2NF tables:
--   * staging.orders_2nf: customer_email and customer_city depend on the
--     customer, and the customer depends on the order. order -> customer ->
--     city is a chain (a transitive dependency), so a shop's city is still
--     stored once per order, and Bilal Traders still has two.
--   * staging.products_2nf: the category is a free-text label, so the same
--     category can be spelled two ways. Categories get their own table and
--     products point to one.
--
-- Fix: customers, categories, products, orders and order_items.
--
-- Tenancy (book lesson 19.7): every row is owned by a company (org_id, the
-- company from Step 04's sign-in), and the company is part of every key. Each
-- foreign key includes org_id, so a row can only ever point at a row of the
-- SAME company: an order of company A can't reference company B's customer.
--
-- A copy on purpose: order_items.unit_price repeats a price that products
-- also has (list_price). That breaks 3NF deliberately. The price a shop paid
-- must stay what it was when the catalog price changes later: Basmati Rice
-- sold for 1450.00 until May 2026 and for 1550.00 after.

CREATE SCHEMA sales;

CREATE TABLE sales.categories (
  org_id      text    NOT NULL,
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text    NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE sales.products (
  org_id      text          NOT NULL,
  product_id  integer       GENERATED ALWAYS AS IDENTITY,
  name        text          NOT NULL CHECK (length(trim(name)) > 0),
  category_id integer       NOT NULL,
  list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES sales.categories (org_id, category_id)
);

CREATE TABLE sales.customers (
  org_id      text    NOT NULL,
  customer_id integer GENERATED ALWAYS AS IDENTITY,
  name        text    NOT NULL CHECK (length(trim(name)) > 0),
  email       text    NOT NULL CHECK (email LIKE '%_@_%'),
  city        text    NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE sales.orders (
  org_id       text    NOT NULL,
  order_id     integer GENERATED ALWAYS AS IDENTITY,
  order_number text    NOT NULL,
  customer_id  integer NOT NULL,
  order_date   date    NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id)
);

CREATE TABLE sales.order_items (
  org_id     text          NOT NULL,
  order_id   integer       NOT NULL,
  product_id integer       NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0), -- the copy on purpose
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES sales.products (org_id, product_id)
);

-- Load the demo company's data from the 2NF tables.

INSERT INTO sales.categories (org_id, name)
SELECT DISTINCT org_id, product_category FROM staging.products_2nf;

-- A product's list price is the price of its most recent sale.
INSERT INTO sales.products (org_id, name, category_id, list_price)
SELECT p.org_id, p.product_name, c.category_id, latest.unit_price
FROM staging.products_2nf AS p
JOIN sales.categories AS c ON c.org_id = p.org_id AND c.name = p.product_category
JOIN LATERAL (
  SELECT l.unit_price
  FROM staging.order_lines_1nf AS l
  WHERE l.org_id = p.org_id AND l.product_name = p.product_name
  ORDER BY l.order_date DESC
  LIMIT 1
) AS latest ON true;

-- A customer is identified by email. Their city is the one most of their
-- orders used, so Bilal Traders ends up with one city, not two.
INSERT INTO sales.customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
FROM (
  SELECT org_id, customer_name, customer_email, customer_city, count(*) AS orders
  FROM staging.orders_2nf
  GROUP BY org_id, customer_name, customer_email, customer_city
) AS counted
ORDER BY org_id, customer_email, orders DESC, customer_city;

INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
SELECT o.org_id, o.order_number, c.customer_id, o.order_date
FROM staging.orders_2nf AS o
JOIN sales.customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.order_date, o.order_number;

INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf AS l
JOIN sales.orders AS o ON o.org_id = l.org_id AND o.order_number = l.order_number
JOIN sales.products AS p ON p.org_id = l.org_id AND p.name = l.product_name;
