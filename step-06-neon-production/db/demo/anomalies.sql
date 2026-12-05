-- The flat sheet at a glance: how many rows, orders, shops and products?
SELECT count(*) AS order_lines,
       count(DISTINCT order_number) AS orders,
       count(DISTINCT customer_name) AS shops,
       count(DISTINCT product_name) AS product_cells
FROM staging.flat_sales;

-- The same fact stored many times: Ali General Store's city is repeated on every one of its rows.
SELECT customer_name, customer_city, count(*) AS rows_repeating_it
FROM staging.flat_sales
WHERE customer_name = 'Ali General Store'
GROUP BY customer_name, customer_city;

-- UPDATE ANOMALY (already in the data): one shop, two cities. Which one is true?
SELECT customer_name, customer_city, count(*) AS rows
FROM staging.flat_sales
WHERE customer_name = 'Bilal Traders'
GROUP BY customer_name, customer_city
ORDER BY customer_city;

-- UPDATE ANOMALY (make a new one): Ali General Store moves, but the clerk fixes only one order's rows.
UPDATE staging.flat_sales
SET customer_city = 'Hyderabad'
WHERE customer_name = 'Ali General Store'
  AND order_number = (SELECT min(order_number) FROM staging.flat_sales WHERE customer_name = 'Ali General Store');

-- ...and now the sheet contradicts itself about Ali General Store too.
SELECT customer_city, count(*) AS rows
FROM staging.flat_sales
WHERE customer_name = 'Ali General Store'
GROUP BY customer_city
ORDER BY customer_city;

-- The same problem for products: one product, two categories.
SELECT product_name, product_category, count(*) AS rows
FROM staging.flat_sales
WHERE product_name = 'Tea 450g'
GROUP BY product_name, product_category;

-- INSERT ANOMALY: add a new product, Green Tea 200g, that nobody has ordered yet. Every order column must be filled, so it can't be stored.
INSERT INTO staging.flat_sales (org_id, product_name, product_category, unit_price)
VALUES ('demo', 'Green Tea 200g', 'Beverages', '540.00');

-- DELETE ANOMALY: Iqbal Store has exactly one order line.
SELECT customer_name, customer_city, customer_email, order_number
FROM staging.flat_sales
WHERE customer_name = 'Iqbal Store';

-- Cancel that one order...
DELETE FROM staging.flat_sales WHERE order_number = 'SO-2609-94';

-- ...and the shop's name, email and city are gone too: nothing else remembers Iqbal Store.
SELECT count(*) AS rows_about_iqbal_store
FROM staging.flat_sales
WHERE customer_name = 'Iqbal Store';
