-- 0006: copy the demo company's spreadsheet too, not only its tables.
--
-- compare_designs runs the same question on a company's flat spreadsheet
-- (staging.flat_sales) and on its normalized tables (schema sales). Every
-- query is scoped to the caller's company, so a company needs its own copy of
-- the sheet as well. A real company would upload its own sheet; here it gets
-- a copy of the demo one.
--
-- 0005 is already applied, so this migration replaces the function instead of
-- editing 0005. The body is 0005's, plus the sheet copy at the end. The sheet
-- has no natural key (that is part of what is wrong with it), so it is copied
-- only when the company has no sheet rows yet; running it twice adds nothing.

CREATE OR REPLACE FUNCTION sales.copy_demo_to(target_org text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF target_org IS NULL OR target_org = '' OR target_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_to needs a real company id, not %', coalesce(target_org, 'NULL');
  END IF;

  INSERT INTO sales.categories (org_id, name)
  SELECT target_org, name FROM sales.categories WHERE org_id = 'demo'
  ON CONFLICT (org_id, name) DO NOTHING;

  INSERT INTO sales.products (org_id, name, category_id, list_price)
  SELECT target_org, p.name, tc.category_id, p.list_price
  FROM sales.products AS p
  JOIN sales.categories AS dc ON dc.org_id = 'demo' AND dc.category_id = p.category_id
  JOIN sales.categories AS tc ON tc.org_id = target_org AND tc.name = dc.name
  WHERE p.org_id = 'demo'
  ON CONFLICT (org_id, name) DO NOTHING;

  INSERT INTO sales.customers (org_id, name, email, city)
  SELECT target_org, name, email, city FROM sales.customers WHERE org_id = 'demo'
  ON CONFLICT (org_id, email) DO NOTHING;

  INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
  SELECT target_org, o.order_number, tc.customer_id, o.order_date
  FROM sales.orders AS o
  JOIN sales.customers AS dc ON dc.org_id = 'demo' AND dc.customer_id = o.customer_id
  JOIN sales.customers AS tc ON tc.org_id = target_org AND tc.email = dc.email
  WHERE o.org_id = 'demo'
  ORDER BY o.order_date, o.order_number
  ON CONFLICT (org_id, order_number) DO NOTHING;

  INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT target_org, t_o.order_id, t_p.product_id, i.quantity, i.unit_price
  FROM sales.order_items AS i
  JOIN sales.orders   AS d_o ON d_o.org_id = 'demo' AND d_o.order_id = i.order_id
  JOIN sales.orders   AS t_o ON t_o.org_id = target_org AND t_o.order_number = d_o.order_number
  JOIN sales.products AS d_p ON d_p.org_id = 'demo' AND d_p.product_id = i.product_id
  JOIN sales.products AS t_p ON t_p.org_id = target_org AND t_p.name = d_p.name
  WHERE i.org_id = 'demo'
  ON CONFLICT (org_id, order_id, product_id) DO NOTHING;

  -- New in 0006: the spreadsheet, row for row, problems included.
  IF NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = target_org) THEN
    INSERT INTO staging.flat_sales
      (org_id, order_number, order_date, customer_name, customer_email, customer_city,
       product_name, product_category, unit_price, quantity)
    SELECT target_org, order_number, order_date, customer_name, customer_email, customer_city,
           product_name, product_category, unit_price, quantity
    FROM staging.flat_sales
    WHERE org_id = 'demo'
    ORDER BY row_id;
  END IF;
END;
$$;
