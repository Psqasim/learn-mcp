# Step 05: Relational databases and normal forms with Neon, my notes

**Live MCP URL:** https://learn-mcp-step-05.psqasim.workers.dev/mcp

**Done when:** Claude and ChatGPT can answer "who bought the most?" from my Neon database, and the tests show no company can read another's data.

## What the server does now

Step 04's sign-in (Better Auth, Google, D1) is unchanged. The notes tools and the KV namespace are gone; the business data now lives in Neon Postgres.

| Tool | Reads | Who may call it |
| --- | --- | --- |
| `describe_schema` | The five `sales` tables, their columns and constraints (read from Postgres' own catalog), and how many rows the caller's company has in each | Any member |
| `answer_business_question` | One of 10 fixed questions, picked by name from an enum: `sales_summary`, `revenue_by_month`, `top_customers` ("who bought the most?"), `top_products_by_revenue`, `top_products_by_units`, `revenue_by_category`, `revenue_by_city`, `largest_orders`, `price_changes`, `customers_by_last_order`. Ranked questions take an optional `limit` (1 to 20, default 5) | Any member |
| `compare_designs` | The same question on the company's flat spreadsheet and on its normalized tables: `customer_cities`, `product_categories`, `revenue_by_category` | Any member |
| `list_company_members` | D1, as in Step 04 (no email returned) | Admins only |

All four are marked `readOnlyHint: true`. No tool takes SQL, a company id or a user id: the SQL is fixed in `src/sales.ts`, and every data query filters on `org_id = $1`, where `$1` is always the company from the verified token.

Each tool call opens one `pg` Client to Neon, runs its queries and closes it (`src/db.ts`). Nothing is kept in the Worker's memory between requests.

## Where everything lives

| What | Where |
| --- | --- |
| Worker | `learn-mcp-step-05` |
| Sign-in data | D1 `learn-mcp-step-05-auth` (its own, not Step 04's) |
| Business data | Neon project `learn-mcp`, branch `step-05` (the deployed Worker), with child branches `dev` (local work) and `test` (the test run) |
| Neon migrations | `db/migrations/0001` to `0006`, applied in order by `scripts/migrate.mjs`, which records each one in `public.schema_migrations` so it runs only once |
| D1 migrations | `migrations/0001_better_auth.sql`, applied by wrangler |

Connection strings are only in git-ignored files (`.dev.vars`, `.dev.vars.step05`, `.dev.vars.test`) and in the Worker secret `DATABASE_URL`, never in the code. `.dev.vars.example` lists the names with placeholders.

## From a spreadsheet to 3NF

The demo company's data starts as a spreadsheet export and is normalized one step at a time. Each step is its own migration, and the earlier tables stay (in schema `staging`) so the difference can be shown. The numbers below are what the migrations produced on the `dev` branch and what `db/demo/anomalies.sql` and `db/demo/normal-forms.sql` showed.

### The flat sheet (`0001`, `staging.flat_sales`)

One row per order line, every column text, and the customer's and product's details typed again on every row: 292 rows, 148 orders, 9 shops, 13 different "product" cells.

Problems built in, as real sheets have them:

- **Update anomaly:** a fact stored many times can disagree with itself. Bilal Traders appears with two cities (Lahore and Gujranwala), and Tea 450g with two categories ("Beverages" and "Beverage"). Changing Ali General Store's city on one order's rows left the sheet contradicting itself again.
- **Insert anomaly:** a new product nobody has ordered (Green Tea 200g) can't be stored, because every order column is required.
- **Delete anomaly:** Iqbal Store has one order. Deleting it removed the shop's name, email and city too.
- **Several values in one cell:** three rows hold several products, prices and quantities in one cell (for example `Sugar 1kg, Tea 450g` with `160.00, 980.00`).

### First normal form (`0002`, `staging.order_lines_1nf`)

Rule: one value per cell, and a key that identifies each row.

- The three multi-product rows are split with `unnest(string_to_array(...))`, so 292 rows become **296** lines and 13 product cells become **10** products.
- Key: `(org_id, order_number, product_name)`.
- Columns get real types: `date`, `numeric(10,2)` with `CHECK (unit_price >= 0)`, `integer` with `CHECK (quantity > 0)`.

### Second normal form (`0003`)

Rule: every non-key column depends on the **whole** key.

In 1NF the key is (order, product), but the order date and customer depend only on the order, and the category depends only on the product (partial dependencies). So the table is split:

- `staging.orders_2nf`, key `(org_id, order_number)`: **148** orders.
- `staging.products_2nf`, key `(org_id, product_name)`: **10** products. Each product now has one category, so Tea 450g had to get one: its most-used one, **Beverages**.
- `staging.order_lines_2nf`: **296** lines, with foreign keys to both.

### Third normal form (`0004`, schema `sales`)

Rule: no non-key column depends on another non-key column.

In 2NF an order still carries the customer's email and city: order → customer → city is a chain (a transitive dependency), so Bilal Traders still had two cities. And a category was still free text, so it could be spelled two ways. The final design:

- `sales.categories`: **5** categories, each name once.
- `sales.products`: **10** products, each pointing to one category.
- `sales.customers`: **9** customers, identified by email, each with **one** city: the one most of their orders used (Bilal Traders → Lahore).
- `sales.orders`: **148** orders, each pointing to one customer.
- `sales.order_items`: **296** lines.

With this design, the anomalies above are gone (checked in `db/demo/normal-forms.sql`, inside a transaction that is rolled back):

- Green Tea 200g can be inserted as a product with no orders.
- Deleting Iqbal Store's only order leaves Iqbal Store, Quetta, in `customers`.
- A city or category is stored once, so it can't disagree with itself.

### The copy on purpose

`order_items.unit_price` repeats a price that `products.list_price` also holds, which breaks 3NF deliberately. The price a shop paid must not change when the catalog price changes later. Basmati Rice 5kg has list price 1550.00, but 11 lines were sold at 1450.00 and 11 at 1550.00, and revenue is always quantity × the price actually paid. `price_changes` shows this.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "contains"
    products ||--o{ order_items : "is sold as"

    categories {
        text org_id PK
        integer category_id PK
        text name UK "unique per org"
    }
    products {
        text org_id PK, FK
        integer product_id PK
        text name UK "unique per org"
        integer category_id FK
        numeric list_price "CHECK >= 0"
    }
    customers {
        text org_id PK
        integer customer_id PK
        text name
        text email UK "unique per org, CHECK looks like an email"
        text city
    }
    orders {
        text org_id PK, FK
        integer order_id PK
        text order_number UK "unique per org"
        integer customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        integer order_id PK, FK
        integer product_id PK, FK
        integer quantity "CHECK > 0"
        numeric unit_price "the price paid, CHECK >= 0"
    }
```

## The company in every key

Every table has `org_id` (the company from Step 04's sign-in) as part of its primary key, and every foreign key includes it, for example `FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id)`. So a row can only point at a row of the **same** company. Inserting an order for company `other` that points at a demo customer was refused by Postgres (`orders_org_id_customer_id_fkey`), with no check in the code.

The company always comes from the verified token (`identity.orgId`), never from tool input. Row-level security is not used yet (it comes in Step 06); in this step, isolation rests on the `org_id = $1` filter in every query and on the keys above.

The demo data belongs to the company `demo`, which no signed-in user has. `sales.copy_demo_to(company)` (migrations `0005` and `0006`) copies the demo tables and the demo sheet into a real company. `npm run seed:mine:step05 -- <company id>` ran it for my company on the `step-05` branch: 9 customers, 10 products, 148 orders, 296 order items. Before that, Claude got "nobody yet" and 0 rows in every table (`claude-3.png`), even though the demo data was in the same tables.

## Tests

`npm test`: **43 tests in 4 files, all passing.** They run in the Workers runtime against the real Neon `test` branch, not a mock. A global setup resets that branch (drops our schemas), applies every migration and seeds the test companies once:

- `org-a`: a copy of the demo data.
- `org-b`: a copy plus one customer only it has, "Zeta Only-B Store", with an order of 1,550,000.00, and two sheet rows for two different shops both called "Twin Mart".
- `org-empty`: no data.

| File | Tests | What it shows |
| --- | --- | --- |
| `sales.test.ts` | 15 | Every data query contains `org_id = $1`; the tools are read-only; SQL text or a limit above 20 is refused; all 10 questions run; the expected numbers (148 orders, Basmati's two prices, Iqbal Store quiet since 2026-09-02); `describe_schema` counts (5, 10, 9, 148, 296) and `org_id` in every table and foreign key; the three comparisons (Bilal Traders' two cities, two shops sharing a name kept apart by email, 13 cells vs 10 products, a revenue gap of 11510.00 from the 3 skipped rows) |
| `isolation.test.ts` | 11 | No tool takes a company or user id; `list_company_members` is admin-only; company B's top customer is Zeta, and Zeta never appears in any of company A's 10 answers or 3 comparisons; A has 148 orders and B 149; `describe_schema` counts only the caller's rows; a company with no data gets empty answers; a member reads the same data as an admin of the same company |
| `auth.test.ts` | 10 | Step 04's sign-in checks: `/mcp` without a valid token gets 401, a forged token is refused, the consent page names the app, the return host and the signed-in account, escaped |
| `cimd-fetch.test.ts` | 7 | Step 04's client metadata fetch limits |

`npm run typecheck` is clean.

## Tested live

- **Claude** (`claude.png`): "Who bought the most?" → `top_customers` → Dua Supermarket, Karachi, 19 orders, 64,160.00. `claude-2.png`: "Why was this data split into tables?" → `compare_designs` (Bilal Traders' two cities, 13 cells for 10 products, the 11,510 revenue gap). `claude-4.png`: the connector with its four read-only tools. `claude-5.png`: "Explain my sales database design" → `describe_schema` → the five tables with my company's row counts and how they connect.
- **ChatGPT** (`chatgpt.png`): the same question, the same answer, Dua Supermarket 64,160.00. `chatgpt-2.png`: "Which products changed price?" → Basmati Rice 5kg, 1,450 and 1,550. `chatgpt-3.png`: "Explain my sales database design" → the five tables and their row counts.

## Problems I hit

- **Test timeouts.** Two tests loop over ten questions, and each call opens a new connection to Neon in Singapore, which took longer than Vitest's 5-second default. I raised `testTimeout` to 20 seconds in `vitest.config.ts`.
- **Migrations ran on the wrong branch.** `npm run migrate` applied all six migrations to a database that turned out not to be `dev` (`dev` and `step-05` were checked afterwards, and neither had received them). I put each branch's connection string into its own file again (`.dev.vars` → `dev`, `.dev.vars.step05` → `step-05`, `.dev.vars.test` → `test`) and migrated: `dev` got all six from empty (this was the fresh-branch check), `step-05` needed only `0006`.
- **The consent page still talked about notes.** After deploying, the page said the app could "read, create and delete your notes", from Step 04. I changed it to say the app can read the company's sales data and can't change anything, updated the test and redeployed.

## Second AI review (ChatGPT)

I gave ChatGPT a zip of the code (without NOTES.md, the env files and the screenshots) and asked for a review. It found no cross-tenant read path and gave 8.4/10; part of the lost points were for NOTES.md, the screenshots and `.dev.vars.example`, which were in the repo but left out of the zip on purpose. Its other findings, checked against the code:

| Finding | What I did |
| --- | --- |
| `compare_designs` `customer_cities` grouped the sheet by customer **name**, while the customers table identifies a customer by **email**, so two shops with the same name would look like one shop with two cities | Fixed: the sheet is grouped by email. A test seeds two "Twin Mart" shops with different emails in company B's sheet and checks they stay two shops |
| The test reset drops our schemas, so a wrong `TEST_DATABASE_URL` could wipe the dev or step-05 branch | Fixed: before resetting, the test setup compares the test database's host with the ones in `.dev.vars` and `.dev.vars.step05` and stops if they match |
| Every database error told the model to wait and retry, even a missing table | Fixed: Postgres error classes 42, 3F and 28 (missing table or schema, refused login) now say the server isn't set up correctly and retrying won't help |
| An order can't hold the same product on two lines | Kept as a known gap (below) |
| The revenue comparison adds the category totals in JavaScript numbers | Kept as a known gap (below) |

## Known gaps

- **An order can hold each product only once.** `order_items` has the key `(org_id, order_id, product_id)`, and 1NF and 2NF use the product name the same way. Two lines of the same product in one order (say, one at a discount) would fail the 1NF migration. The demo data never does this. Fixing it means a line number in the key, a change to migrations already applied on `dev` and `step-05`.
- **The revenue comparison's totals are added in JavaScript.** The category revenues come from Postgres as exact decimals, but `compare_designs` adds them up as JavaScript numbers for its one-line finding. At these amounts the rounded result is exact (the test checks 11510.00), and the rows themselves are untouched; very large totals could be off by a cent.
- **No row-level security yet.** Isolation depends on every query including `org_id = $1` (a test checks this) and on the company-scoped keys. Postgres doesn't enforce it per row yet; Step 06 adds that.
- **One connection per tool call.** Each call connects to Neon directly with the `pg` driver. Step 06 moves this to Hyperdrive.
- **A user belongs to one company** (from Step 04): the company is fixed when the user connects.
- **`npm audit` reports 4 high-severity warnings, all from one package.** `ws` 8.0.0 to 8.22.2 (a memory-exhaustion issue, GHSA-37g9-w4hg-h9qr) sits inside `miniflare`, which `wrangler` and `@cloudflare/vitest-plugin` use to simulate Workers locally. It is dev and test tooling only; the deployed Worker runs on Cloudflare's `workerd` and does not include it. The fix needs `wrangler` 4.171.0, outside our pinned versions, and `npm audit fix --force` would change versions without review, so I left it. I'll update `wrangler` and the Vitest plugin together once compatible versions are available.

## Reflection

- **What I learned:** how Neon branches work: one parent branch for the step (`step-05`) with child branches for `dev` and `test`, so my experiments and tests never touch the live data. I also learned that every new Worker URL needs its own redirect URI in Google Cloud, and how the MCP server connects to Neon and fetches the answer when Claude or ChatGPT asks "who bought the most?".
- **What was hard and how I got past it:** keeping three connection strings in three files was confusing, and once the migrations ran on the wrong database. I put each branch's string back in its own file, migrated `dev` and `step-05` again, and checked which migrations each one had.
- **What I will learn next on my own:** row-level security in Postgres and Hyperdrive, so the database itself blocks another company's rows (Step 06).
