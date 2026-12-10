# Manual run: 20 prompts in Claude and ChatGPT

Run on 10 December 2026 in claude.ai and ChatGPT with the step 19 connector, all 20 prompts in each. Prompt 13 was run again after each of two fixes: in both clients after the first (version `08059fb7`), and in Claude after the second (version `85fea924`). The other 19 prompts were not run again.

| | Claude | ChatGPT |
| --- | --- | --- |
| First run | 19 of 20 | 19 of 20 |
| After the first fix to prompt 13 | 19 of 20 | 20 of 20 |
| After the second fix | 20 of 20 | 20 of 20 |

| # | Prompt | Expected tool | Expected screen | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_dashboard` period=last_quarter | dashboard | pass | pass |
| 2 | Give me an overview of the business over the last 12 months. | `show_dashboard` period=last_12_months | dashboard | pass | pass |
| 3 | What will next quarter look like? Show me a sales forecast. | `show_dashboard` panels=forecast | dashboard | pass | pass |
| 4 | How is this year going so far? | `show_dashboard` period=year_to_date | dashboard | pass | pass |
| 5 | Show me a dashboard of the last 30 days. | `show_dashboard` period=last_30_days | dashboard | pass | pass |
| 6 | Compare last month's sales with the month before, on one screen. | `show_dashboard` period=last_month | dashboard | pass | pass |
| 7 | Show me our best customers and best selling products on one dashboard. | `show_dashboard` | dashboard | pass | pass |
| 8 | I want to see a sales dashboard with all-time totals. | `show_dashboard` period=all_time | dashboard | pass | pass |
| 9 | Give me a quick KPI screen for last month. | `show_dashboard` period=last_month | dashboard | pass | pass |
| 10 | Just show me revenue by product as a chart. | `get_sales_summary` groupBy=product | sales-chart | pass | pass |
| 11 | What orders came in this week? I want to look through them. | `list_orders` | orders-table | pass | pass |
| 12 | Make me a full sales report with approval, not just a screen. | `generate_sales_report` | task-status | pass | pass |
| 13 | Did we sell more in the last 12 months or the 12 months before? | `show_dashboard` period=last_12_months | dashboard | fail twice (sales chart); **pass** after the second fix | fail first (sales chart); **pass** after the fix |
| 14 | Show me our recent orders and key numbers for the last 30 days. | `show_dashboard` period=last_30_days | dashboard | pass | pass |
| 15 | Which products drove last quarter's sales? Put it on a dashboard. | `show_dashboard` period=last_quarter | dashboard | pass | pass |
| 16 | Show me our latest orders. | `list_orders` | orders-table | pass | pass |
| 17 | Chart our sales month by month. | `get_sales_summary` groupBy=month | sales-chart | pass | pass |
| 18 | Which customers have gone quiet and not ordered for a while? | `answer_business_question` question=customers_by_last_order | none | pass | pass |
| 19 | I want to record a new order. | `show_order_form` | order-form | pass | pass |
| 20 | Make me a sales report for the last 12 months. | `generate_sales_report` | task-status | pass | pass |
