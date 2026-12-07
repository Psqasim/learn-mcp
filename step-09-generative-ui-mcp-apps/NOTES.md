# Step 09 notes

Live server: https://learn-mcp-step-09.psqasim.workers.dev/mcp

## Setup: a copy of step 8 with its own resources

Step 9 starts as a copy of the step 8 code (typecheck passes; the full suite passed, 281 tests, apart from one test that failed once with an empty tool result and passed when its file was run again, as one `create-order` test did in step 8; the cause was not found). It deploys as its own Worker, `learn-mcp-step-09`, so step 8 stays live.

| Resource | Step 9 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-09` |
| D1 (sign-in data) | yes | `learn-mcp-step-09-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-09-settings` |
| Hyperdrive, shared database | yes | `learn-mcp-step-09-db` |
| Hyperdrive, enterprise database | yes | `learn-mcp-step-09-enterprise-db` |
| Neon branch | **no, shared with step 8** | `step-08` |

Both Hyperdrive configs have query caching off. The secrets (`BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) were entered with `wrangler secret put`, and the Google sign-in client has this Worker's callback address added.

**Why the Neon branch is shared:** the free plan allows 10 branches and the project is at that limit. This step adds screens, not tables, so it needs no migration of its own. The effect is that the live databases (`neondb`, `stockroom_enterprise`) and their rows, including policy documents written by `add_policy_document`, are seen by both the step 8 and the step 9 Worker. The test databases are shared too, and every test run resets them. A later step that changes the schema needs a branch of its own.

## Checks after the first deploy

- `POST /mcp` without a token answers 401; the discovery page answers 200.
- The Worker was added to Claude as a custom connector and signed in with Google; the list of 16 tool rows appeared.

## The three screens

Each screen is a `ui://` resource served by the Worker, built with React and the standard `@modelcontextprotocol/ext-apps` APIs only. Every tool that opens a screen still returns a text answer and structured content, for clients that show no screens.

| Screen | Opened by | What the person can do | Size |
| --- | --- | --- | --- |
| `ui://stockroom/orders-table.html` | `list_orders` | read the orders, press **Load more** | about 450 KB |
| `ui://stockroom/sales-chart.html` | `get_sales_summary` | switch between month, product and customer | about 450 KB |
| `ui://stockroom/order-form.html` | `show_order_form` | choose a customer and products, press **Record order** | about 455 KB |

- **Build:** `npm run build:widgets` (`scripts/build-widgets.mjs`) turns each `widgets/<name>/` into one self-contained HTML page and writes the pages into `src/widgets.generated.ts`, which is not committed. `typecheck`, `test` and `deploy` run it first. Most of the size is the MCP client that `ext-apps` bundles.
- **Calls back to the server:** the table calls `list_orders` with the next cursor, the chart calls `get_sales_summary`, and the form calls `get_order_form_options` (hidden from the model with `visibility: ["app"]`) and then `create_order`. There is no second way to write an order.
- **Saving:** nothing is saved until the person presses **Record order**. The button is disabled while saving and the form locks after success. If no answer comes back, the form also stays locked, because `create_order` is not idempotent and a second send could record the order twice. A customer name that several customers share is never chosen for the person. The estimate is computed in whole cents; the saved price is set by the server.
- **Tenant isolation:** the screens hold no company data and are the same for every company. Each tool a screen calls takes no company id and resolves the signed-in company again, through the same tenant helpers as before. Tests against the real test database show that one company's results hold none of another's rows, that the form's lists are per company, and that `create_order` refuses another company's customer in the same words as a customer that does not exist. This was **not** checked by hand with a second live account in this step.
- **Untrusted text:** names are rendered by React as text. A test renders a hostile customer name, and another scans the widget sources for `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `document.write` and `eval(`. The scan covers those names only, not every way of building HTML.

## Which screen the model picks (tried by hand, 7 December 2026)

The tool descriptions say when to use each tool and what not to repeat. Tests check what the descriptions say, not whether a model obeys them. There is no model-driven eval in this step.

| Prompt | Claude | ChatGPT |
| --- | --- | --- |
| Show my recent orders | orders table | orders table |
| How are my sales doing by product? | sales chart | sales chart, followed by a longer analysis than the description asks for |
| I want to record an order for Bilal Traders | order form, customer already chosen | asked for the products in chat first; opened the form, customer already chosen, after "open form" |
| Record an order for Bilal Traders: 5 Sugar 1kg | `create_order` directly, after the permission prompt | showed its own confirmation, then `create_order` |

The last row is what `create_order`'s description asks for: when the customer, products and quantities are all given, record the order without the form. The client still asked before saving (`claude-direct-create.png`).

## Differences between the clients

- **Cached tool list.** After tools or descriptions change, Claude needed the connector removed and added again. ChatGPT kept its old list even after disconnect and connect; the plugin had to be deleted and created again.
- **Repeating the table.** Before the descriptions were improved, ChatGPT wrote its own second table under the screen (`chatgpt-duplicate-table.png`). It did not in the later run.
- **Theme.** The screens apply the host's theme and style variables. Dark mode was not tested.

## Checks

- 326 tests in 21 files pass, on the real Neon test databases.
- Seen failing once and passing when run again, cause not found: a "Connection terminated unexpectedly" in one cross-tenant test, and a first run that stopped while the Neon compute was still waking up.
- Orders were recorded live through the form in both clients.
- The screens' entry points (`main.tsx`), which talk to the host, have no automated tests: there is no test host. That includes typing into the form, the double-click guard on **Record order**, the one-switch-at-a-time guard on the chart and the screens' error states. The logic and the rendering are tested; the form was used by hand.
- The compiler does not see `value` on a `select` element in this project's type setup, so the form reads it through one small helper.

## Second-AI review (ChatGPT, 7 December 2026)

It read the code from a zip and did not run the tests. It found no cross-tenant leak and no HTML injection.

| Finding | What changed |
| --- | --- |
| After "no answer came back", the form could be sent again | the form stays locked |
| A prefilled name shared by two customers chose the first one | nothing is chosen, and the form says why |
| Two quick chart switches could answer out of order | one switch at a time |
| The screens' host calls are not tested | not done: listed under Checks |
| The injection scan was described too broadly | the sentence above now names what it scans |

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png`, `chatgpt.png` | the orders table |
| `claude-chart.png`, `chatgpt-chart.png` | the sales chart |
| `claude-form.png`, `chatgpt-form.png` | the order form with the customer chosen |
| `claude-order-saved.png`, `chatgpt-order-saved.png` | an order recorded through the form |
| `claude-direct-create.png` | the permission prompt when the order was fully specified |
| `chatgpt-duplicate-table.png` | the repeated table, before the descriptions changed |

## Done when

- Asking for orders, for how sales are doing, or to record an order shows the matching screen in Claude and ChatGPT (with the differences noted above).
- A screen can read more and record an order only through the server's tools, for the signed-in company only.
- A client without screens still gets a text answer and structured content.

## Reflection (in my words)

- **What I learned:** a screen is just a resource that a tool points to; the tool must still answer in text, and the screen talks back to the server through the same tools, so the same checks apply.
- **What was hard and how I got past it:** the screens did not show at first because the clients were holding the old tool list. Adding the Claude connector again and creating a new ChatGPT plugin fixed it. I also learned that a description guides the model but cannot force it.
- **What I will learn next on my own:** how to test a screen in a test host with sample results, including dark mode and the error states.
