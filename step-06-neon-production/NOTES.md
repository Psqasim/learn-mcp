# Step 06: Neon in production, my notes

**Live MCP URL:** https://learn-mcp-step-06.psqasim.workers.dev/mcp

**Done when:** Claude and ChatGPT can page through my orders, summarize them and record a new order through Hyperdrive, and the tests show that Postgres itself (row-level security, as a role that can't bypass it) keeps every company to its own rows.

## What the server does now

Step 05's sign-in (Better Auth, Google, D1) and its four read-only tools are unchanged in what they return. Three tools are new:

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_orders` | Lists the company's orders, newest first, with optional filters `from`, `to` (ISO dates), `customer` and `product` (1 to 100 characters, case-insensitive). `limit` is 1 to 50 (default 20). Each page returns a `nextCursor`, and passing it back as `cursor` gives the next page. Every page also carries the totals for the whole filter (order count and revenue) | read-only |
| `get_sales_summary` | Revenue, orders and units grouped by `month`, `product` or `customer`, for an optional date range. `limit` is 1 to 50 (default 12), and the answer says how many groups exist in total | read-only |
| `create_order` | Records one new order: a customer (by name or email), 1 to 20 lines of `{product, quantity}` (quantity 1 to 10,000, each product once) and an optional `orderDate` (not in the future). The unit price is copied from the product's list price inside the database. Returns the order number (`SO-YYYYMMDD-XXXXXXXX`), the lines and the total | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false` |

No tool takes SQL, a company id or a user id. The company always comes from the verified token.

**Paging.** `list_orders` uses a keyset cursor, not an offset: orders are sorted by `(order_date DESC, order_id DESC)`, and the cursor is that pair for the last row, base64url-encoded. The next page asks for rows strictly "after" it, so an order added between two pages can't make an existing row repeat or be skipped. Paging isn't a snapshot, though: an order added while I'm paging, newer than the cursor, isn't in the rest of that run (starting again from the first page shows it). A cursor that doesn't decode, or holds an impossible date or an id too big for a Postgres integer, is refused with a clear error. The cursor isn't signed, so a caller can move their own position, but only within their own company's orders. When nothing matches, the answer is the same text whatever the reason ("No orders match these filters…"), so it doesn't reveal whether a name exists in another company.

**Writing in one transaction.** `create_order` finds the customer, finds every product, inserts the order and inserts its lines inside one transaction. If the customer or any product isn't found, or a customer name matches two shops, the tool returns an error ending in "Nothing was saved." and the transaction is rolled back. For two shops with the same name, the error asks for the email instead. The products table's `UNIQUE (org_id, name)` is case-sensitive, so "Detergent 1kg" and "DETERGENT 1KG" can both exist; a product name that matches two products like that is refused too, rather than one of them being picked silently. Totals are added in whole paisa (cents), so 3 × 1550.00 + 5 × 160.00 is exactly 5450.00.

## How the Worker reaches Neon

| What | Where |
| --- | --- |
| Worker | `learn-mcp-step-06` |
| Sign-in data | D1 `learn-mcp-step-06-auth` (its own, not Step 05's) |
| Business data | Neon branch `step-06` (made from `step-05`), with child branches `step-06-dev` (local work) and `step-06-test` (the test run) |
| Connection | Hyperdrive config `learn-mcp-step-06-db`, binding `HYPERDRIVE` |
| Neon migrations | `db/migrations/0001` to `0008`, applied by `scripts/migrate.mjs` on all three branches |

`npx wrangler hyperdrive get` on the config shows: user `stockroom_app`, the direct Neon host (not the `-pooler` one, because Hyperdrive does the pooling itself), and `caching.disabled: true`, so a cached answer for one company can never be handed to another.

The Worker has no `DATABASE_URL` secret any more. `src/db.ts` opens a `pg` Client on `env.HYPERDRIVE.connectionString` for each tool call and closes it afterwards. Its secrets are `BETTER_AUTH_SECRET` (new for this step), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The owner's connection strings are only in git-ignored files, used by the migration, seed and test scripts. `.dev.vars.example` lists the four env files with placeholders.

## Row-level security

**The connector role (`0007`).** `stockroom_app` is a login role with `NOBYPASSRLS`, `NOCREATEDB` and `NOCREATEROLE`. It may read the five `sales` tables and `staging.flat_sales`, and may only `INSERT` into `sales.orders` and `sales.order_items`. It has no `UPDATE`, `DELETE` or `TRUNCATE`, and it can't run `sales.copy_demo_to`.

**The policies (`0008`).** Ten tables (the five in `sales` and the five in `staging`) have row-level security enabled **and forced**, with one policy each:

```sql
CREATE POLICY company_rows ON <table> FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

`USING` decides which rows a query can see; `WITH CHECK` decides which rows it may write. With no tenant set, `current_setting` returns NULL and the policy matches nothing.

**Setting the company (`forTenant` in `src/db.ts`).** Every tool runs its queries through one helper: `BEGIN`, then `SELECT set_config('app.tenant_id', $1, true)` with the company from the token, then the work, then `COMMIT` (or `ROLLBACK` on any error). The `true` makes the setting last only until the transaction ends, so a connection that Hyperdrive gives to the next request never still carries the last company. Every query also still filters on `org_id = $1`, so a missing policy and a missing filter would both have to happen before rows could leak.

The Neon owner role (`neondb_owner`) has `BYPASSRLS`. Only the migration and seed scripts and the test setup use it; the Worker never does.

## Tests

`npm test`: **145 tests in 9 files, all passing**, in the Workers runtime against the real Neon `step-06-test` branch. The tools connect through a local Hyperdrive binding as `stockroom_app`, the same role as production. The global setup resets the branch, applies every migration as the owner and seeds `org-a` (the demo copy), `org-b` (the copy plus "Zeta Only-B Store", an order SO-ZETA-1 of 1,550,000.00, and two "Twin Mart" sheet rows), `org-empty` and `org-writer` (a copy plus two customers both called "Twin Mart", in Sialkot and Sukkur, and a product "DETERGENT 1KG" beside "Detergent 1kg"). Before resetting, it checks that the test host is not the host in `.dev.vars` or `.dev.vars.step06`.

| File | What it shows |
| --- | --- |
| `connector-role.test.ts` | The tools connect as `stockroom_app`, which has no BYPASSRLS, superuser, CREATEROLE or CREATEDB and isn't in `neon_superuser`; `CREATE TABLE`, `copy_demo_to`, `UPDATE`, `DELETE` and `TRUNCATE` are refused (42501) |
| `data-matrix.test.ts` | RLS is enabled and forced with one policy on all ten tables, and no `SECURITY DEFINER` function or view gets around it; as company A, each of the six tables the connector may read returns only A's rows and none of B's, and with no company set it returns nothing; the four 1NF and 2NF staging tables can't be read by the connector at all; writing a row for B while set to A is refused by `WITH CHECK` (using B's real ids, inside a rolled-back transaction); the company setting is gone after the transaction; 21 tool calls as A never mention Zeta, SO-ZETA-1 or 1550000.00, while B's do |
| `query-check.test.ts` | Each tool's SQL returns the same rows as `stockroom_app` under RLS and as the owner (who bypasses RLS). So every query filters by company itself and doesn't lean on the policy. A positive control proves an unfiltered query does give different results. `create_order`'s read-back is checked separately: order ids are unique across companies, so it is also asked for company B's order id with company A's `$1`, and even the owner gets nothing |
| `orders.test.ts` | The first page is the newest 20 with totals for all 148; paging reaches every one of the 148 orders exactly once, then stops; filters, and totals that match the sum of the pages; a cursor it didn't make and a backwards date range are refused; a cursor with an impossible date or an id past the Postgres integer range decodes to nothing; B's Zeta looks to A exactly like a customer that doesn't exist; the summaries (12 months adding up to the company's revenue, the top 3 of 10 products, customers within a range, an empty range, an unknown grouping) |
| `create-order.test.ts` | The annotations; Basmati priced at the list price 1550.00; two "Twin Mart" shops give an ambiguity error, and the email picks one; a product name matching "Detergent 1kg" and "DETERGENT 1KG" is refused and saves nothing; an unknown product saves nothing; B's Zeta and a made-up name give the same error; bad input is refused; an error inside `forTenant` rolls the whole order back |
| `sales.test.ts` | Step 05's checks, plus: every query in `ORDER_SQL` and `SUMMARY_SQL` contains `org_id = $1` |
| `isolation.test.ts` | Step 05's cross-tenant checks, now through RLS |
| `auth.test.ts` | Step 04's sign-in checks; the consent page says the app can read sales data and record new orders, and can't change or delete existing data |
| `cimd-fetch.test.ts` | Step 04's client metadata fetch limits |

`npm run typecheck` is clean.

## Planted bugs

I planted three bugs, one at a time, to check that the tests catch them, then reverted each one:

| Bug | Data matrix | Query check | Static `org_id = $1` test |
| --- | --- | --- | --- |
| 1. The policy's `WITH CHECK` changed to `true` | **Caught** (3 failures: a row for B was "written" while set to A) | passed | passed |
| 2. A tool used `withDb` instead of `forTenant`, so no company was set | **Caught** (6 failures: company A saw 0 orders) | passed | passed |
| 3. The `org_id` filter removed from `SUMMARY_SQL.product` | passed (RLS still hid B's rows) | **Caught** | **Caught** |

Each layer catches a different kind of mistake, which is why all three exist. In bug 2, the "never shows Zeta" test still passed: an empty answer leaks nothing, so only the data test that expects A's 148 orders noticed.

## Tested live

- **Claude:** `claude.png`: the connector, with `create_order` listed under write tools and the other six as read-only (from the annotations). `claude-2.png`: the first page of orders, 148 orders worth 447,870.00. `claude-3.png`: the next 5 orders, through the cursor. `claude-4.png`: sales by month and the top 3 products for March to June 2026. `claude-5.png`: `create_order` recorded SO-20261205-D04C9EE8 (3 Basmati Rice 5kg at 1,550.00 and 5 Sugar 1kg at 160.00, total 5,450.00). `claude-6.png`: the most recent order, with 149 orders and 453,320.00 in total.
- **ChatGPT:** `chatgpt.png`: the consent page, "Allow ChatGPT to use your sales data?". `chatgpt-2.png`: ChatGPT's permission prompt for a read tool. `chatgpt-3.png` and `chatgpt-4.png`: orders 1 to 5 (including Claude's SO-20261205-D04C9EE8) and orders 6 to 10. `chatgpt-5.png`: sales by month. `chatgpt-6.png`: the top 3 products for March to June 2026 (Tea 450g 35,280, Basmati Rice 5kg 34,050, Detergent 1kg 24,300). `chatgpt-7.png`: ChatGPT asking before it saves, because I had set `create_order` to "Always ask" there. `chatgpt-8.png`: `create_order` recorded SO-20261205-A3474B8C for Bilal Traders, Lahore, 5,450.00. `chatgpt-9.png`: the most recent order, with 150 orders and 458,770.00 in total.

## Problems I hit

- **`ALTER ROLE` was refused.** Migration `0007` first listed `NOSUPERUSER` and `NOREPLICATION`, and Neon's owner isn't a superuser, so Postgres refused it on all three branches. A new role is created without either, so I removed them and the migration ran.
- **The env check read every key as missing.** Some env files have Windows line endings (CRLF), so a key name ended in `\r`. The check now splits on `\r?\n`.
- **Hyperdrive create said "Invalid URL".** I had pasted the command with the placeholders still in it. With the real values it worked.
- **Google sign-in failed with `invalid_code`.** `wrangler tail` showed `invalid_client`: I had put the Google client secret with quotation marks around it. Putting it again without them fixed it.
- **Planted bug 1 first failed for the wrong reason.** The `WITH CHECK` tests used made-up ids, so the insert was stopped by a foreign key (23503), not by the policy. I rewrote them to use B's real ids inside a transaction that is always rolled back; then the bug showed as "written".
- **The consent page still said "It can't change anything".** That stopped being true once `create_order` existed. I changed the text to say it can record new orders but can't change or delete existing data, updated the test and redeployed.

## Second AI review (ChatGPT)

I gave ChatGPT a zip of the step (code, tests, migrations, NOTES.md and `.dev.vars.example`; no env files and no screenshots) and asked for a review. It found no cross-tenant read or write path and gave 9.0/10. Its findings, checked against the code:

| Finding | What I did |
| --- | --- |
| Product names are matched in any letter case, but the table's `UNIQUE (org_id, name)` is case-sensitive, so two products like "Sugar 1kg" and "SUGAR 1KG" could both match and `create_order` would silently use one | Fixed: `create_order` refuses a name that matches more than one product and saves nothing. A test seeds "DETERGENT 1KG" beside "Detergent 1kg" and checks the refusal |
| The cursor accepted a date that only looks like one (`2026-13-45`) and an id too big for a Postgres integer, which would end in a database error instead of the clear cursor error | Fixed: the cursor must hold a real calendar date and an id within the integer range; tests cover both |
| The query check didn't cover `create_order`'s read-back statement | Fixed: a separate check, because order ids are unique across companies (see Tests) |
| The NOTES said an order added during paging can't cause skips, which is too broad: a new order newer than the cursor isn't in the rest of that run | Fixed the wording here and in the code comment |
| No screenshots in the zip | Left out of the zip on purpose; they are in this folder |
| The test and typecheck results couldn't be checked from a zip | I ran them; the result is under Tests |

## Known gaps

- **Product names are only unique per exact spelling in the database.** `create_order` refuses a name that matches two products, but the table itself still allows "Sugar 1kg" and "SUGAR 1KG" side by side. A unique index on `(org_id, lower(name))` would stop that at the source; it would be a new migration on all three branches.

- **`create_order` doesn't ask for confirmation itself.** Claude saved its order without asking because the tool was set to "Always allow" in Claude; ChatGPT asked because I set it to "Always ask". That is the client's setting, not the server's. A server-side confirmation (elicitation) comes in Step 16.
- **`create_order` isn't idempotent.** Calling it twice with the same input records two orders, each with its own number. The two orders above (one from Claude, one from ChatGPT) are separate orders.
- **No tool changes or deletes an order.** The connector role isn't even allowed to.
- **The owner role bypasses RLS.** The migration and seed scripts and the test setup connect as `neondb_owner`, which has `BYPASSRLS`. The Worker never uses it.
- **A user belongs to one company** (from Step 04): the company is fixed when the user connects.
- **`npm audit` warns about `ws`** inside `miniflare` (dev and test tooling only), as in Step 05.

## Practice questions

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B (marked against the answers: 10/10)

## Reflection

- **What I learned:** row-level security (ENABLE and FORCE, `USING` for reads and `WITH CHECK` for writes, the company set per transaction) and a connector role that can't bypass it. I also learned about connection pooling: a pool keeps database connections open and reuses them, so each request doesn't build a new one. Neon's own pooler is off in my Hyperdrive config (the direct host) on purpose, because Hyperdrive is the pool here, and its query caching is off so one company's answer can't be served to another.
- **What was hard and how I got past it:** Google sign-in failed after deploying. `wrangler tail` showed `invalid_client`: I had put the Google client secret with quotation marks around it, so the extra characters made it wrong. I put the secret again without them and it worked. Understanding why the data matrix couldn't catch a query with no `org_id` filter was hard too, until the query check showed it.
- **What I will learn next on my own:** how Step 07 sends each company to the right database (shared or its own), and how to make `create_order` safe to retry so a repeated call doesn't record the same order twice.
