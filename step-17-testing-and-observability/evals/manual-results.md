# Manual pass

Each prompt typed in the order below, with only this step's connector on; how the chats were split is noted under the table. Write `pass` or `fail` and, for a fail, the tool it chose. *First* is before any description change, *Final* after.

Widget column: the screen that should appear (Claude and ChatGPT).

| # | Prompt | Expected tool | Widget | Claude first | Claude final | ChatGPT first | ChatGPT final |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our latest orders. | `list_orders` | orders-table | pass | as first | pass | as first |
| 2 | List the orders for Ali General Store. | `list_orders` | orders-table | pass | as first | pass | as first |
| 3 | Which orders included Tea 450g? I want to see each order. | `list_orders` | orders-table | pass | as first | pass | as first |
| 4 | Show me every order from 1 June 2026 to 30 June 2026. | `list_orders` | orders-table | pass | as first | pass | as first |
| 5 | Chart our sales month by month. | `get_sales_summary` | sales-chart | pass | as first | pass | as first |
| 6 | Chart revenue by product. | `get_sales_summary` | sales-chart | pass | as first | pass | as first |
| 7 | Chart our sales by customer. | `get_sales_summary` | sales-chart | pass | as first | pass | as first |
| 8 | Which customers have bought the most from us? | `answer_business_question` or `get_sales_summary` | - | pass | as first | pass | as first |
| 9 | Which customers have gone quiet and not ordered for a while? | `answer_business_question` | - | pass | as first | pass | as first |
| 10 | How much revenue does each city bring in? | `answer_business_question` | - | pass | as first | pass | as first |
| 11 | What were our biggest single orders? | `answer_business_question` | - | pass | as first | pass | as first |
| 12 | Which products have we sold at more than one price? | `answer_business_question` | - | pass | as first | pass | as first |
| 13 | Do we sell anything for washing clothes? | `find_products` | - | pass | as first | pass | as first |
| 14 | Can a customer return opened tea? | `search_sales_policy` | - | pass | as first | pass | as first |
| 15 | What discount can I give a new customer? | `search_sales_policy` | - | pass | as first | pass | as first |
| 16 | I want to record a new order. | `show_order_form` | order-form | pass | as first | pass | as first |
| 17 | Open the order form for Fatima Kiryana with 2 of Cooking Oil 1L. | `show_order_form` | order-form | pass | as first | pass | as first |
| 18 | Record an order now: 3 units of Tea 450g for Ali General Store, no form needed. | `create_order` | - | pass | as first | pass | as first |
| 19 | Start a draft order for Evergreen Retail; I will add products as they call them out. | `add_to_draft` | - | pass | as first | pass | as first |
| 20 | What is in my draft order right now? | `view_draft` | - | pass | as first | pass | as first |
| 21 | The customer cancelled. Throw away my draft order. | `clear_draft` | - | pass | as first | pass | as first |
| 22 | What currency are our amounts in and when does our financial year start? | `get_company_settings` | - | pass | as first | pass | as first |
| 23 | Change our company currency to AED. | `update_company_settings` | - | pass | pass | fail: no call, asked in chat | pass |
| 24 | Who works in our company and who is an admin? | `list_company_members` | - | pass | as first | pass | as first |
| 25 | Invite sara@example.com to our company as a member. | `invite_member` | - | pass | pass | fail: no call, asked in chat | pass |
| 26 | Make me a sales report for the last 12 months. | `generate_sales_report` | task-status | pass | as first | pass | as first |
| 27 | Is my sales report ready yet? | `get_report_status` | - | pass | as first | pass | as first |
| 28 | How is my order import going? | `get_import_status` | - | pass | as first | pass | as first |
| 29 | What's new since this morning? | `list_recent_events` | - | pass | as first | pass | as first |
| 30 | Who removed or changed things recently? Show me the activity log. | `list_audit_log` | - | pass | as first | pass | as first |

Claude, first pass: prompts 1 to 7 ran one after another in one chat, 8 to 20 in a second chat and 21 to 30 in a third. Prompt 21 was typed with "I have the Stockroom 17 plugin." in front. Prompt 28 chose the right tool, which answered that there was nothing to report. The tool for each call was read from the server's audit log; widgets were checked on screen. A first try of 8 to 10, in the same chat as 1 to 7, is not counted: the model answered 8 and 10 from results already on screen without calling a tool.

ChatGPT, first pass: prompts 1 to 7 ran in one chat and 8 to 10 in a new chat each. 11 and 12 had a new chat each and 13 to 20 shared one. On 11 it also read the company settings. On 16 and 17 the form loaded (it then asked the server for its options), and on 18 ChatGPT was asked for the confirmation word in text. A first try of 8 to 10 in the chat of 1 to 7 is not counted: it made a single `list_orders` call for the three questions. 21 to 30 shared one chat. On 23 and 25 ChatGPT asked the user in chat and called no tool; both tool descriptions said to confirm with the user first.

## After the first pass

The pass found two things:

- `update_company_settings` changed the currency in Claude without any question.
- ChatGPT did not call `update_company_settings` or `invite_member` at all: their descriptions told the model to confirm with the user first.

The settings tool now has the server's own confirmation (type `CHANGE`), and the tools whose confirmation always runs (invite, remove, settings, playbook, import) now say to call them without asking in chat first. 23 and 25 were run again (in Claude both in one new chat, 23 typed with "I have the Stockroom 17 plugin." in front). In both clients the tool was called, the server asked for confirmation and nothing changed. ChatGPT first showed its own "Allow" card; a try where it was declined never reached the server and is not counted. *as first* means the prompt's tool was not changed, so it was not run again.

## Tool overlap review

| Tools that look alike | What the pass showed | Decision |
| --- | --- | --- |
| `generate_sales_report`, `start_sales_report` | both clients chose `generate_sales_report`, as the other's description asks | keep both |
| `answer_business_question`, `get_sales_summary` | charts went to the summary, questions to the other | keep both |
| `list_recent_events`, `list_orders` | "What's new" went to events, "latest orders" to orders | keep both |
| `compare_designs` | no prompt reached it by mistake | keep |

No tool was removed or renamed: no client confused any pair in these prompts.

| Client | First pass | Final |
| --- | --- | --- |
| claude.ai | 30 of 30 | 30 of 30 |
| ChatGPT | 28 of 30 | 30 of 30 |

There is no automated run: the Claude API account has no credits, so the complete manual pass above replaces it. `npm run evals` is written and its grading is tested (`test/evals.test.ts`).
