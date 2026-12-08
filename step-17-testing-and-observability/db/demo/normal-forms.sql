-- 1NF: the three multi-product cells became one row per product.
SELECT (SELECT count(*) FROM staging.flat_sales) AS flat_rows,
       (SELECT count(*) FROM staging.order_lines_1nf) AS rows_in_1nf,
       (SELECT count(DISTINCT product_name) FROM staging.order_lines_1nf) AS products_in_1nf;

-- 2NF: each order and each product is stored once.
SELECT (SELECT count(*) FROM staging.orders_2nf) AS orders,
       (SELECT count(*) FROM staging.products_2nf) AS products,
       (SELECT count(*) FROM staging.order_lines_2nf) AS order_lines;

-- 2NF made us choose one category for Tea 450g.
SELECT product_name, product_category FROM staging.products_2nf WHERE product_name = 'Tea 450g';

-- 3NF: the final tables for the demo company.
SELECT (SELECT count(*) FROM sales.categories  WHERE org_id = 'demo') AS categories,
       (SELECT count(*) FROM sales.products    WHERE org_id = 'demo') AS products,
       (SELECT count(*) FROM sales.customers   WHERE org_id = 'demo') AS customers,
       (SELECT count(*) FROM sales.orders      WHERE org_id = 'demo') AS orders,
       (SELECT count(*) FROM sales.order_items WHERE org_id = 'demo') AS order_items;

-- 3NF: Bilal Traders now has exactly one city, stored once.
SELECT name, city FROM sales.customers WHERE org_id = 'demo' AND name = 'Bilal Traders';

-- The copy on purpose: one list price for Basmati Rice, but each sale keeps the price it was sold at.
SELECT p.name, p.list_price, i.unit_price AS sold_at, count(*) AS order_lines
FROM sales.order_items i
JOIN sales.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
WHERE i.org_id = 'demo' AND p.name = 'Basmati Rice 5kg'
GROUP BY p.name, p.list_price, i.unit_price
ORDER BY sold_at;

-- The insert anomaly is gone: a new product with no orders is just a row in products.
INSERT INTO sales.products (org_id, name, category_id, list_price)
SELECT 'demo', 'Green Tea 200g', category_id, 540.00 FROM sales.categories WHERE org_id = 'demo' AND name = 'Beverages';

-- The delete anomaly is gone: cancel Iqbal Store's only order, and the shop is still known.
DELETE FROM sales.order_items WHERE org_id = 'demo' AND order_id = (SELECT order_id FROM sales.orders WHERE org_id = 'demo' AND order_number = 'SO-2609-94');

DELETE FROM sales.orders WHERE org_id = 'demo' AND order_number = 'SO-2609-94';

SELECT name, city FROM sales.customers WHERE org_id = 'demo' AND name = 'Iqbal Store';

-- Company in every key: an order for company 'other' can't point at the demo company's customer.
INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
SELECT 'other', 'SO-HACK-1', customer_id, current_date FROM sales.customers WHERE org_id = 'demo' LIMIT 1;
