Live server: https://learn-mcp-step-19.psqasim2.workers.dev/mcp

# Step 19 notes: an intent-driven sales dashboard

## What changed from step 18

- A new tool, `show_dashboard`. The model chooses a **period** (`last_30_days`, `last_month`, `last_quarter`, `year_to_date`, `last_12_months`, `all_time`) and **panels** (`kpis`, `trend`, `top_customers`, `top_products`, `recent_orders`, `forecast`). Both are enums in a strict schema: any other panel, period or argument (a company id included) is refused before a query runs.
- A small widget library in `widgets/shared/`. All names and text are rendered by React as text.

  | Part | In | Components | Used by |
  | --- | --- | --- | --- |
  | KPI card, chart, table | `ui.tsx` | `Panel`, `KpiCard`, `BarList`, `DataTable` | the new `dashboard` widget |
  | Form | `form.tsx` | `Field`, `FieldGroup`, `FormProblems`, `SubmitButton` | order form |
  | Report | `report.tsx` | `ReportCard`, `MoneyTable` | report status |
- A new skill, `sales-dashboard`, that maps questions to a period and panels, and one new optional step in `monthly-sales-review`.
- When the period is changed with a button, the widget tells the model what is on screen (`updateModelContext`).
- The eval set grew from 30 to 45 prompts.

The order form and the report screen were moved onto the library without changing what they show. The orders table and the sales chart are as they were.

## Ten intents

| The user asks | Tool | Period and panels | Screen |
| --- | --- | --- | --- |
| How did we do last quarter? | `show_dashboard` | `last_quarter`: kpis, trend, top_customers | dashboard |
| Give me an overview of the business | `show_dashboard` | `last_12_months`: kpis, trend, top_customers, top_products | dashboard |
| What will next quarter look like? | `show_dashboard` | `last_12_months`: forecast, kpis, trend | dashboard |
| How is this year going? | `show_dashboard` | `year_to_date`: kpis, trend, top_products | dashboard |
| Who are our best customers and products? | `show_dashboard` | top_customers, top_products | dashboard |
| What came in during the last 30 days? | `show_dashboard` | `last_30_days`: recent_orders, kpis | dashboard |
| Chart revenue by product | `get_sales_summary` | `groupBy: product` | sales chart |
| Let me look through the orders | `list_orders` | filters | orders table |
| I want to record a new order | `show_order_form` | | order form |
| Make me a sales report with approval | `generate_sales_report` | | report status |

The skill behind the first six is `sales-dashboard`; for a month-end review it is `monthly-sales-review` with the company playbook.

## Choices worth explaining

- **The server does the arithmetic.** Totals and groups come from SQL, money stays an exact decimal string, and the only calculations in TypeScript (a percentage and an average) run on whole cents. The widget receives at most 5 rows per list, never the orders behind them.
- **A percentage only when it means something.** The first version showed "+2853%" for the last 12 months, because the year before held only a few days of sales. Now a percentage is given only when the company's records reach back over the period before (give or take a week). The figures of the period before are still returned.
- **The forecast is simple and says so.** The average of the last three complete months, held flat for each month of the next calendar quarter, labelled "estimate". With fewer than two of those months having sales, there is no forecast. My first version forecast the three months starting with the current one, which is not what "next quarter" means.

## Resources

| Resource | Step 19 |
| --- | --- |
| Worker | `learn-mcp-step-19` |
| D1 (sign-in) | `learn-mcp-step-19-auth` |
| KV | `learn-mcp-step-19-settings` |
| Queues | `learn-mcp-step-19-order-imports`, `-order-imports-dlq`, `-events` |
| Workflow | `learn-mcp-step-19-sales-report` |
| Rate limit namespace | 1901 |
| Neon and Hyperdrive | shared, see below |

Limits of the free plans, and what I did:

- Neon allows 10 branches and all are used, so this step uses the same branch (`step-08`) and the same two Hyperdrive configs as steps 14 to 18. No migration was needed. Companies are separate rows under row-level security.
- Cloudflare allows 5 cron triggers per account and earlier steps hold them, so this step has **no cron**. The hourly sweep for events that missed the queue does not run here; events are still published when they happen.
- This step has one environment. Staging and the approval pipeline stay in step 18; `.github/workflows/step-19.yml` runs the checks and tests.

## Tenant isolation

`show_dashboard` takes no company: it comes from the verified token, every statement filters on `org_id`, and it runs inside the tenant transaction under row-level security. In `test/dashboard.test.ts`, company B has a customer only it has, with a very large order: it never appears in company A's dashboard in any panel or period, and it does appear in company B's. Isolation is shown by these tests, not by the screenshots.

## Evaluation

[evals/manual-run.md](evals/manual-run.md): 20 prompts, each run by hand in Claude and in ChatGPT. First run: 19 of 20 in each. Both failed prompt 13, "Did we sell more in the last 12 months or the 12 months before?", with the sales chart instead of the dashboard. Both still answered that the earlier year is too thin to compare.

Fix: the tool result had stopped returning the earlier period's figures when it withheld the percentage, and the description did not mention comparing periods. I put the figures back and named that question in the description and the skill. On the rerun ChatGPT opened the dashboard (20 of 20). Claude did not: it used `answer_business_question` and `get_sales_summary`, and answered correctly. So I changed the other side too: the descriptions of `get_sales_summary` and `answer_business_question` now say that comparing two periods belongs to `show_dashboard`. After that Claude opened the dashboard (20 of 20). Only prompt 13 was run again, so the other 19 results are from before these description changes.

The automated eval script was not run: I have no Claude API credits. `test/evals.test.ts` checks that every expected tool, argument and screen in the 45 prompts exists.

## Where generative UI helped, and where a fixed screen is better

Helped:

- A manager's vague question ("how did we do last quarter?") became one screen with the right period and three panels, with no menu.
- The same tool served an overview, a forecast and a customers-and-products view just by choosing panels.
- After I pressed "This year" it knew which period I was looking at.

A fixed screen is better:

- Order entry. The same fields every time, so the order form stays a fixed widget.
- A report that needs approval has fixed stages; a screen composed on the fly would only hide them.

What did not work as well:

- Two reasonable tools for one question (prompt 13). Saying when to use the dashboard was not enough; the other tools also had to say when not to use them.
- ChatGPT added its own tables under the widget and once wrote "improved dramatically" next to a comparison the server had marked as too thin. The server controls the widget, not the model's wording.
- The widget reports the period and panels to the model, not the figures, so after a button press Claude reasoned from the numbers of the earlier call.

## How to run it

From this folder: `npm install`, `npm run typecheck`, `npm test` (needs `.dev.vars.test` with the test database URLs), `npm run dev` for a local Worker, and `npm run deploy`. In Claude or ChatGPT, add the live `/mcp` URL as a custom connector and sign in.

## Checks

- Typecheck and the architecture check (9 rules) pass.
- 489 tests in 31 files, cross-tenant tests included, on the Neon test databases. After moving the form and report screens onto the library, the five affected test files (112 tests) were run again, and after the last description change the widget and sales test files passed.
- `npm run smoke` passes against the live server (5 of 5).
- Deployed version `85fea924`. On the version before it (`1d03eb8f`), the order form and the report screen were opened again in Claude and looked and behaved as before.

## Screenshots

| File | Client | Shows |
| --- | --- | --- |
| `claude.png` | Claude | "How did we do last quarter?": key numbers, trend, top customers |
| `claude-forecast.png` | Claude | "What will next quarter look like?": the forecast panel |
| `chatgpt.png` | ChatGPT | best customers and best products |
| `chatgpt-recent.png` | ChatGPT | key numbers and recent orders for the last 30 days |

## Reflection (in my words)

- What I learned: generative UI here does not mean the model draws the screen. It picks from parts I approved, and the server decides the numbers and who may see them.
- What was hard and how I got past it: the screens looked right but said odd things ("+2853%", a "next quarter" that started this month). I only saw it by using them in both clients and reading the screenshots, then fixed the server and added tests.
- What I will learn next on my own: how to write tool descriptions that keep two similar tools apart, and to measure that with automated evals instead of by hand.
