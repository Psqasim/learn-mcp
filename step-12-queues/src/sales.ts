// The sales queries: every SQL statement the tools can run, written here by
// us, never by the model.
//
// The model only picks a question by name. Every statement filters on
// `org_id = $1`, and $1 is always the company from the verified identity
// (server.ts passes identity.orgId), never a value the model typed. A test
// checks that every statement in this file contains that filter.
//
// Every join also matches org_id, because the company is part of every key.
//
// Types: Postgres numeric (money) arrives from the pg driver as a string such
// as "1450.00", which keeps it exact. Counts are cast to ::int so they arrive
// as numbers, and dates are formatted with to_char so they arrive as text.
import type { Client } from "pg";

export type Row = Record<string, string | number | boolean | null>;

interface Question {
  description: string;
  // Ranked questions also take $2, the number of rows to return.
  ranked: boolean;
  sql: string;
}

// Revenue of one order line: what was actually paid, not today's list price.
export const LINE_TOTAL = "i.quantity * i.unit_price";

export const QUESTIONS = {
  sales_summary: {
    description: "Totals: number of orders, units sold, revenue, average order value, first and last order date.",
    ranked: false,
    sql: `
      SELECT count(DISTINCT o.order_id)::int AS orders,
             coalesce(sum(i.quantity), 0)::int AS units_sold,
             coalesce(sum(${LINE_TOTAL}), 0)::numeric(12,2) AS revenue,
             coalesce(round(sum(${LINE_TOTAL}) / nullif(count(DISTINCT o.order_id), 0), 2), 0)::numeric(12,2)
               AS average_order_value,
             to_char(min(o.order_date), 'YYYY-MM-DD') AS first_order,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order
      FROM sales.orders AS o
      JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1`,
  },
  revenue_by_month: {
    description: "Orders and revenue for each month, oldest first.",
    ranked: false,
    sql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             sum(${LINE_TOTAL})::numeric(12,2) AS revenue
      FROM sales.orders AS o
      JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1`,
  },
  top_customers: {
    description: "The customers who bought the most, by revenue (answers \"who bought the most?\").",
    ranked: true,
    sql: `
      SELECT c.name AS customer, c.city,
             count(DISTINCT o.order_id)::int AS orders,
             sum(${LINE_TOTAL})::numeric(12,2) AS revenue
      FROM sales.customers AS c
      JOIN sales.orders AS o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY revenue DESC, c.name
      LIMIT $2`,
  },
  top_products_by_revenue: {
    description: "The products that earned the most revenue.",
    ranked: true,
    sql: `
      SELECT p.name AS product, cat.name AS category,
             sum(i.quantity)::int AS units_sold,
             sum(${LINE_TOTAL})::numeric(12,2) AS revenue
      FROM sales.products AS p
      JOIN sales.categories AS cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      JOIN sales.order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.name, cat.name
      ORDER BY revenue DESC, p.name
      LIMIT $2`,
  },
  top_products_by_units: {
    description: "The products sold in the largest quantities (units, not money).",
    ranked: true,
    sql: `
      SELECT p.name AS product, cat.name AS category,
             sum(i.quantity)::int AS units_sold,
             sum(${LINE_TOTAL})::numeric(12,2) AS revenue
      FROM sales.products AS p
      JOIN sales.categories AS cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      JOIN sales.order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.name, cat.name
      ORDER BY units_sold DESC, p.name
      LIMIT $2`,
  },
  revenue_by_category: {
    description: "Revenue, units and number of products sold for each product category.",
    ranked: false,
    sql: `
      SELECT cat.name AS category,
             count(DISTINCT p.product_id)::int AS products_sold,
             sum(i.quantity)::int AS units_sold,
             sum(${LINE_TOTAL})::numeric(12,2) AS revenue
      FROM sales.categories AS cat
      JOIN sales.products AS p ON p.org_id = cat.org_id AND p.category_id = cat.category_id
      JOIN sales.order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
      WHERE cat.org_id = $1
      GROUP BY cat.category_id, cat.name
      ORDER BY revenue DESC, cat.name`,
  },
  revenue_by_city: {
    description: "Customers, orders and revenue for each customer city.",
    ranked: false,
    sql: `
      SELECT c.city,
             count(DISTINCT c.customer_id)::int AS customers,
             count(DISTINCT o.order_id)::int AS orders,
             sum(${LINE_TOTAL})::numeric(12,2) AS revenue
      FROM sales.customers AS c
      JOIN sales.orders AS o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE c.org_id = $1
      GROUP BY c.city
      ORDER BY revenue DESC, c.city`,
  },
  largest_orders: {
    description: "The single orders with the highest total, with customer and date.",
    ranked: true,
    sql: `
      SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer,
             count(*)::int AS lines,
             sum(${LINE_TOTAL})::numeric(12,2) AS order_total
      FROM sales.orders AS o
      JOIN sales.customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_number, o.order_date, c.name
      ORDER BY order_total DESC, o.order_number
      LIMIT $2`,
  },
  price_changes: {
    description: "Products that were sold at more than one price, with today's list price and the lowest and highest price paid.",
    ranked: false,
    sql: `
      SELECT p.name AS product, p.list_price,
             min(i.unit_price) AS lowest_sold_at,
             max(i.unit_price) AS highest_sold_at,
             count(DISTINCT i.unit_price)::int AS different_prices
      FROM sales.products AS p
      JOIN sales.order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.name, p.list_price
      HAVING count(DISTINCT i.unit_price) > 1
      ORDER BY p.name`,
  },
  customers_by_last_order: {
    description: "Every customer with the date of their last order, longest-quiet first (customers with no orders come first).",
    ranked: false,
    sql: `
      SELECT c.name AS customer, c.city,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
             count(o.order_id)::int AS orders
      FROM sales.customers AS c
      LEFT JOIN sales.orders AS o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY max(o.order_date) ASC NULLS FIRST, c.name`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export async function answerQuestion(db: Client, orgId: string, name: QuestionName, limit: number): Promise<Row[]> {
  const question: Question = QUESTIONS[name];
  const params = question.ranked ? [orgId, limit] : [orgId];
  const { rows } = await db.query<Row>(question.sql, params);
  return rows;
}

// ---------------------------------------------------------------------------
// describe_schema: the shape of the sales tables, read from Postgres itself,
// so the answer can never drift from the real schema.

const TABLE_PURPOSES: Record<string, string> = {
  categories: "Product categories, each name stored once per company.",
  products: "The catalog: each product once, with its category and current list price.",
  customers: "The shops that buy, each once, identified by email, with one city.",
  orders: "One row per order: which customer ordered, and when.",
  order_items:
    "One row per product in an order: quantity and the price actually paid. unit_price copies the list price on purpose, so an old order keeps the price it was sold at.",
};

export interface TableDescription {
  name: string;
  purpose: string;
  rowsForYourCompany: number;
  columns: { name: string; type: string; nullable: boolean }[];
  constraints: { name: string; definition: string }[];
}

export const SCHEMA_SQL = {
  // The column list and the keys are the same for every company: they
  // describe the design, not anyone's data.
  columns: `
    SELECT table_name, column_name, data_type, is_nullable = 'YES' AS nullable
    FROM information_schema.columns
    WHERE table_schema = 'sales'
    ORDER BY table_name, ordinal_position`,
  constraints: `
    SELECT rel.relname AS table_name, con.conname AS name, pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint AS con
    JOIN pg_class AS rel ON rel.oid = con.conrelid
    JOIN pg_namespace AS ns ON ns.oid = rel.relnamespace
    WHERE ns.nspname = 'sales' AND con.contype IN ('p', 'u', 'f', 'c')
    ORDER BY rel.relname, con.contype, con.conname`,
  // The row counts are data, so they are scoped to the caller's company.
  rowCounts: `
    SELECT 'categories' AS table_name, count(*)::int AS row_count FROM sales.categories WHERE org_id = $1
    UNION ALL SELECT 'products', count(*)::int FROM sales.products WHERE org_id = $1
    UNION ALL SELECT 'customers', count(*)::int FROM sales.customers WHERE org_id = $1
    UNION ALL SELECT 'orders', count(*)::int FROM sales.orders WHERE org_id = $1
    UNION ALL SELECT 'order_items', count(*)::int FROM sales.order_items WHERE org_id = $1`,
};

export async function describeSchema(db: Client, orgId: string): Promise<TableDescription[]> {
  const columns = await db.query<{ table_name: string; column_name: string; data_type: string; nullable: boolean }>(
    SCHEMA_SQL.columns,
  );
  const constraints = await db.query<{ table_name: string; name: string; definition: string }>(SCHEMA_SQL.constraints);
  const counts = await db.query<{ table_name: string; row_count: number }>(SCHEMA_SQL.rowCounts, [orgId]);

  return Object.keys(TABLE_PURPOSES).map((table) => ({
    name: `sales.${table}`,
    purpose: TABLE_PURPOSES[table]!,
    rowsForYourCompany: counts.rows.find((r) => r.table_name === table)?.row_count ?? 0,
    columns: columns.rows
      .filter((c) => c.table_name === table)
      .map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
    constraints: constraints.rows
      .filter((c) => c.table_name === table)
      .map((c) => ({ name: c.name, definition: c.definition })),
  }));
}

// ---------------------------------------------------------------------------
// compare_designs: the same question on the company's flat spreadsheet
// (staging.flat_sales) and on its normalized tables (schema sales).

interface Comparison {
  description: string;
  flatSql: string;
  normalizedSql: string;
}

export const COMPARISONS = {
  customer_cities: {
    description: "Which city is each customer in? The sheet repeats the city on every row, so it can disagree with itself.",
    // Grouped by email, the same identity the customers table uses, so two
    // different shops that share a name are not counted as one shop with two
    // cities.
    flatSql: `
      SELECT min(customer_name) AS customer,
             string_agg(DISTINCT customer_city, ' | ' ORDER BY customer_city) AS cities,
             count(DISTINCT customer_city)::int AS city_count
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY customer_email
      ORDER BY customer`,
    normalizedSql: `
      SELECT name AS customer, city
      FROM sales.customers
      WHERE org_id = $1
      ORDER BY name`,
  },
  product_categories: {
    description:
      "Which category is each product in? The sheet types the category on every row, and some cells hold several products.",
    flatSql: `
      SELECT product_name AS product,
             string_agg(DISTINCT product_category, ' | ' ORDER BY product_category) AS categories,
             count(DISTINCT product_category)::int AS category_count
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY product_name
      ORDER BY product_name`,
    normalizedSql: `
      SELECT p.name AS product, cat.name AS category
      FROM sales.products AS p
      JOIN sales.categories AS cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE p.org_id = $1
      ORDER BY p.name`,
  },
  revenue_by_category: {
    description:
      "Revenue per category. Rows that squeeze several products into one cell can't be multiplied out, so the sheet leaves them out.",
    // A cell like "Sugar 1kg, Tea 450g" with price "160.00, 980.00" is not a
    // number, so only single-product rows can be added up.
    flatSql: `
      SELECT product_category AS category,
             count(*)::int AS sheet_rows,
             sum(unit_price::numeric * quantity::int)::numeric(12,2) AS revenue
      FROM staging.flat_sales
      WHERE org_id = $1 AND product_name NOT LIKE '%,%'
      GROUP BY product_category
      ORDER BY product_category`,
    normalizedSql: QUESTIONS.revenue_by_category.sql,
  },
} satisfies Record<string, Comparison>;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

// Rows of the sheet that hold several products in one cell (they break 1NF).
export const MULTI_PRODUCT_ROWS_SQL = `
  SELECT count(*)::int AS rows FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%,%'`;

export interface ComparisonResult {
  flatSheet: Row[];
  normalized: Row[];
  finding: string;
}

export async function compareDesigns(db: Client, orgId: string, name: ComparisonName): Promise<ComparisonResult> {
  const comparison: Comparison = COMPARISONS[name];
  const flatSheet = (await db.query<Row>(comparison.flatSql, [orgId])).rows;
  const normalized = (await db.query<Row>(comparison.normalizedSql, [orgId])).rows;

  if (flatSheet.length === 0 && normalized.length === 0) {
    return { flatSheet, normalized, finding: "Your company has no sales data yet, so there is nothing to compare." };
  }

  // The finding is counted from the rows above, not written in advance.
  let finding: string;
  if (name === "customer_cities") {
    const conflicting = flatSheet.filter((r) => Number(r.city_count) > 1).map((r) => r.customer);
    finding =
      `The sheet gives ${conflicting.length} customer(s) more than one city` +
      (conflicting.length ? ` (${conflicting.join(", ")})` : "") +
      `. The normalized customers table stores one city per customer, for ${normalized.length} customer(s).`;
  } else if (name === "product_categories") {
    const multiProduct = flatSheet.filter((r) => String(r.product).includes(",")).length;
    const conflicting = flatSheet
      .filter((r) => !String(r.product).includes(",") && Number(r.category_count) > 1)
      .map((r) => r.product);
    finding =
      `The sheet has ${flatSheet.length} different "product" cells: ${multiProduct} of them hold several products in one cell, ` +
      `and ${conflicting.length} product(s) appear under more than one category` +
      (conflicting.length ? ` (${conflicting.join(", ")})` : "") +
      `. The normalized tables have ${normalized.length} products, each in exactly one category.`;
  } else {
    const skipped = (await db.query<{ rows: number }>(MULTI_PRODUCT_ROWS_SQL, [orgId])).rows[0]?.rows ?? 0;
    const flatTotal = flatSheet.reduce((sum, r) => sum + Number(r.revenue), 0);
    const normalizedTotal = normalized.reduce((sum, r) => sum + Number(r.revenue), 0);
    finding =
      `The sheet shows ${flatSheet.length} categories and a total of ${flatTotal.toFixed(2)}, ` +
      `leaving out ${skipped} row(s) with several products in one cell. ` +
      `The normalized tables show ${normalized.length} categories and a total of ${normalizedTotal.toFixed(2)}, ` +
      `a difference of ${(normalizedTotal - flatTotal).toFixed(2)}.`;
  }
  return { flatSheet, normalized, finding };
}
