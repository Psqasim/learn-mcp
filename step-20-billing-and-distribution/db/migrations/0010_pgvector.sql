-- 0010: search by meaning (Step 08): pgvector, policy passages, product
-- descriptions.
--
-- An embedding is a list of numbers a model makes from text, so that texts
-- with similar meaning get similar lists. pgvector stores the list in a
-- `vector(n)` column and finds the nearest ones with cosine distance (<=>).
-- n must match the model: bge-m3 on Workers AI returns 1,024 numbers, so every
-- column here is vector(1024), and an insert of any other length fails.
--
-- Passages and embeddings are business data like any other: an org_id in
-- every key, row-level security enabled AND forced, and one policy that checks
-- reads (USING) and writes (WITH CHECK) against the company set for the
-- transaction (migration 0008). So a search by meaning can only ever see the
-- signed-in company's passages, with no extra filter needed for safety.

-- The extension is created in `public`, outside our two schemas, so the test
-- reset (which drops `sales` and `staging`) doesn't remove it: IF NOT EXISTS.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per policy document of a company, such as "discounts".
CREATE TABLE sales.policy_documents (
  org_id      text NOT NULL CHECK (org_id <> ''),
  -- A short lowercase name, used in citations: "discounts, line 3".
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  title       text NOT NULL CHECK (length(trim(title)) > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- The user id (from the verified token) of the admin who last replaced it,
  -- or 'seed' for the documents the npm run embed script loads.
  updated_by  text NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule: a passage, with the line it came from, so every answer
-- can cite exactly where it was found.
CREATE TABLE sales.policy_passages (
  org_id      text    NOT NULL,
  document_id text    NOT NULL,
  line        integer NOT NULL CHECK (line >= 1),
  content     text    NOT NULL CHECK (length(trim(content)) > 0 AND length(content) <= 1000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  -- The company is part of the key, so a passage can only belong to a
  -- document of the SAME company. Replacing a document removes its passages.
  FOREIGN KEY (org_id, document_id)
    REFERENCES sales.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Product descriptions, searched by meaning ("something to wash clothes").
-- Nullable: a product with no description or no embedding simply isn't found
-- by meaning (it still is by name, in the other tools).
ALTER TABLE sales.products
  ADD COLUMN description text CHECK (description IS NULL OR length(trim(description)) > 0),
  ADD COLUMN description_embedding vector(1024);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales.policy_documents', 'sales.policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY company_rows ON %s FOR ALL TO PUBLIC
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END
$$;

-- The connector (the Worker) searches, and lets an admin replace a document:
-- upsert its row, delete its old passages, insert the new ones. Nothing more:
-- no DELETE of a document row, and no TRUNCATE for anyone.
GRANT SELECT, INSERT, UPDATE ON sales.policy_documents TO stockroom_app;
GRANT SELECT, INSERT, DELETE ON sales.policy_passages TO stockroom_app;
-- products: stockroom_app already has SELECT on the whole table, new columns
-- included. It gets no UPDATE: embeddings are written by the owner's
-- npm run embed script, never by the Worker.

-- One plain sentence per demo product. Written here, in the migration, so
-- every database gets exactly the same text, and so a company created later
-- by copy_demo_to gets it too (below). Matched by name for every company that
-- already has these products.
UPDATE sales.products SET description = CASE name
  WHEN 'Basmati Rice 5kg'     THEN 'Long-grain basmati rice in a five kilogram bag, for everyday cooking and biryani.'
  WHEN 'Cooking Oil 1L'       THEN 'One litre bottle of refined vegetable oil for frying and cooking.'
  WHEN 'Sugar 1kg'            THEN 'One kilogram pack of white granulated sugar for tea, baking and sweets.'
  WHEN 'Tea 450g'             THEN 'A 450 gram pack of black tea leaves for brewing hot chai.'
  WHEN 'Mineral Water 1.5L'   THEN 'A 1.5 litre bottle of drinking water, for people who are thirsty.'
  WHEN 'Soap Bar'             THEN 'A bar of soap for washing hands and the body.'
  WHEN 'Shampoo 200ml'        THEN 'A 200 millilitre bottle of shampoo for washing hair.'
  WHEN 'Detergent 1kg'        THEN 'A one kilogram pack of washing powder for cleaning clothes and laundry.'
  WHEN 'Dish Wash 500ml'      THEN 'A 500 millilitre bottle of liquid soap for washing plates, pots and cutlery.'
  WHEN 'Biscuits Family Pack' THEN 'A large family pack of sweet biscuits, a snack to eat with tea.'
END
WHERE name IN (
  'Basmati Rice 5kg', 'Cooking Oil 1L', 'Sugar 1kg', 'Tea 450g', 'Mineral Water 1.5L',
  'Soap Bar', 'Shampoo 200ml', 'Detergent 1kg', 'Dish Wash 500ml', 'Biscuits Family Pack'
);

-- copy_demo_to (0005) now copies the description too, so a company seeded
-- later has the same sentences. It does not copy an embedding: those are made
-- by npm run embed (or the test setup) for each company on its own. Only the
-- products insert changes; the privileges set in 0007 (no PUBLIC execute) stay.
CREATE OR REPLACE FUNCTION sales.copy_demo_to(target_org text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF target_org IS NULL OR target_org = '' OR target_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_to needs a real company id, not %', coalesce(target_org, 'NULL');
  END IF;

  INSERT INTO sales.categories (org_id, name)
  SELECT target_org, name FROM sales.categories WHERE org_id = 'demo'
  ON CONFLICT (org_id, name) DO NOTHING;

  INSERT INTO sales.products (org_id, name, category_id, list_price, description)
  SELECT target_org, p.name, tc.category_id, p.list_price, p.description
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
