-- 0005: copy the demo company's sales into another company.
--
-- The sample data belongs to the company 'demo'. A signed-in user only ever
-- sees their own company's rows, so to see data they need their own copy.
-- npm run seed:mine (and the tests) call this function with a company id.
--
-- It matches rows by their natural keys (category and product name, customer
-- email, order number), so running it twice adds nothing the second time.

CREATE FUNCTION sales.copy_demo_to(target_org text) RETURNS void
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
END;
$$;
