// What the order form screen needs to fill its two drop-downs: the company's
// customers and products. Read by the form itself (an app-only tool), never
// by the model.
//
// Same rules as orders.ts: every statement is fixed text, filters on
// `org_id = $1` ($1 is always the verified company), and no input from the
// model or the widget reaches the SQL except the page size we set here.
import type { Client } from "pg";

// A form with more than this many choices isn't a usable drop-down. A
// company with more customers or products gets `truncated`, and the person is
// told to name the rest in chat instead.
export const MAX_FORM_CHOICES = 200;

export const OPTIONS_SQL = {
  // `ref` is what create_order is given to find the customer: the name, or the
  // email only when two customers share that name (create_order asks for the
  // email then). The email is never shown on the form.
  customers: `
    SELECT c.name,
           c.city,
           CASE WHEN count(*) OVER (PARTITION BY lower(c.name)) > 1
                THEN coalesce(c.email, c.name) ELSE c.name END AS ref,
           count(*) OVER ()::int AS total
    FROM sales.customers AS c
    WHERE c.org_id = $1
    ORDER BY c.name, c.customer_id
    LIMIT $2`,
  // list_price is only shown as an estimate: create_order charges the price
  // in the database at the moment of the sale, never one sent from the form.
  products: `
    SELECT p.name,
           p.list_price::numeric(12,2) AS list_price,
           count(*) OVER (PARTITION BY lower(p.name)) > 1 AS ambiguous,
           count(*) OVER ()::int AS total
    FROM sales.products AS p
    WHERE p.org_id = $1
    ORDER BY p.name
    LIMIT $2`,
};

export interface OrderFormOptions {
  customers: { name: string; city: string; ref: string }[];
  products: { name: string; listPrice: string; ambiguous: boolean }[];
  totalCustomers: number;
  totalProducts: number;
  // The date create_order treats as "today" (UTC): the form can't offer a later one.
  today: string;
}

export async function orderFormOptions(db: Client, orgId: string): Promise<OrderFormOptions> {
  const customers = (
    await db.query<{ name: string; city: string; ref: string; total: number }>(OPTIONS_SQL.customers, [
      orgId,
      MAX_FORM_CHOICES,
    ])
  ).rows;
  const products = (
    await db.query<{ name: string; list_price: string; ambiguous: boolean; total: number }>(OPTIONS_SQL.products, [
      orgId,
      MAX_FORM_CHOICES,
    ])
  ).rows;
  return {
    customers: customers.map(({ name, city, ref }) => ({ name, city, ref })),
    products: products.map((p) => ({ name: p.name, listPrice: p.list_price, ambiguous: p.ambiguous })),
    totalCustomers: customers[0]?.total ?? 0,
    totalProducts: products[0]?.total ?? 0,
    today: new Date().toISOString().slice(0, 10),
  };
}
