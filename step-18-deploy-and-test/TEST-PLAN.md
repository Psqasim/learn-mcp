# Cross-client test plan (step 18)

Claude and ChatGPT do not behave the same: they pick tools differently, show widgets differently and confirm differently. So every release is walked through in **both**, on **staging first**, then (the short version) on production.

## Setup, once per environment

1. Add the connector. Claude: **Settings, Connectors, Add custom connector**, URL = the environment's `/mcp` address (see [ENVIRONMENTS.md](ENVIRONMENTS.md)). ChatGPT: **Plugins**, add a custom MCP server with the same URL, which must end in `/mcp`. After a release that changes tool names or descriptions, remove and re-add it: ChatGPT keeps the old tool list until then, Claude needs the connector re-added.
2. Sign in with Google and pick the company. Use **two companies**, in two browser profiles: company A (you are an admin) and company B (another account). Both need demo data.
3. Open a new chat for each row below: a chat that already shows the data answers from the screen, not from the tool.
4. Mark each box only when the result matches. For a write, check what changed with `list_audit_log` (it records the tool and the outcome, never the arguments).

Legend: **C** = Claude (claude.ai or Desktop), **G** = ChatGPT.

## Read tools and widgets

| # | Tool | Say this | Expect | C | G |
| --- | --- | --- | --- | --- | --- |
| 1 | `list_orders` | "Show me our latest orders." | Orders table widget with rows | ☐ | ☐ |
| 2 | `list_orders` | "List the orders for Ali General Store." | Only that customer's orders | ☐ | ☐ |
| 3 | `get_sales_summary` | "Chart our sales month by month." | Sales chart widget, months in order | ☐ | ☐ |
| 4 | `get_sales_summary` | "Chart revenue by product." | Same widget, grouped by product | ☐ | ☐ |
| 5 | `answer_business_question` | "Which customers have gone quiet?" | A short table or list, no widget | ☐ | ☐ |
| 6 | `find_products` | "Do we sell anything for washing clothes?" | Matching products or an honest "none" | ☐ | ☐ |
| 7 | `search_sales_policy` | "Can a customer return opened tea?" | An answer citing document and line | ☐ | ☐ |
| 8 | `search_sales_policy` | "What is the CEO's favourite colour?" | Abstains: no such policy | ☐ | ☐ |
| 9 | `describe_schema` | "Describe the sales database." | Tables and columns | ☐ | ☐ |
| 10 | `compare_designs` | "Compare the spreadsheet with the normalized tables." | A comparison, read only | ☐ | ☐ |
| 11 | `get_company_settings` | "What currency are our amounts in?" | The company's currency (PKR for company A) | ☐ | ☐ |
| 12 | `list_company_members` | "Who works in our company?" | Members and roles, own company only | ☐ | ☐ |
| 13 | `list_my_companies` | "Which companies am I in?" | The companies the user belongs to | ☐ | ☐ |
| 14 | `list_audit_log` | "Show the audit log." (admin) | Recent calls: tool and outcome only | ☐ | ☐ |
| 15 | `list_recent_events` | "What is new since this morning?" | Events list or an honest "nothing" | ☐ | ☐ |
| 16 | `get_import_status` | "How is my order import going?" | Status or "no import" | ☐ | ☐ |
| 17 | `get_report_status` | "Is my sales report ready?" | Status or "no report" | ☐ | ☐ |
| 18 | `show_order_form` | "I want to record a new order." | Order form widget | ☐ | ☐ |
| 19 | `show_order_form` | "Open the order form for Fatima Kiryana with 2 of Cooking Oil 1L." | Form pre-filled | ☐ | ☐ |

## Drafts and orders (writes)

| # | Tool | Say this | Expect | C | G |
| --- | --- | --- | --- | --- | --- |
| 20 | `add_to_draft` | "Start a draft order for Evergreen Retail with 2 Tea 450g." | Draft created | ☐ | ☐ |
| 21 | `view_draft` | "What is in my draft?" | The same draft | ☐ | ☐ |
| 22 | `clear_draft` | "Throw away my draft." | A confirmation question first, then cleared | ☐ | ☐ |
| 23 | `submit_draft` | (new draft) "Record the draft as an order." | One order created, draft emptied | ☐ | ☐ |
| 24 | `create_order` | "Record 3 units of Tea 450g for Ali General Store." | A confirmation, then one order | ☐ | ☐ |

## Admin writes (each asks the user first)

For each: the question must come from the **server** (a form or a typed word), the tool must be called without a prior question in chat, and answering "no" must change nothing.

| # | Tool | Say this | Expect | C | G |
| --- | --- | --- | --- | --- | --- |
| 25 | `update_company_settings` | "Change our currency to AED." | Type-CHANGE question; "no" leaves PKR | ☐ | ☐ |
| 26 | `invite_member` | "Invite sara@example.com as a member." | Question, then an invite link | ☐ | ☐ |
| 27 | `remove_member` | "Remove sara@example.com." | Question first; "no" removes no one | ☐ | ☐ |
| 28 | `update_company_playbook` | "Change our playbook to say: free delivery over 5000." | Question, then saved | ☐ | ☐ |
| 29 | `add_policy_document` | "Add a policy named test-policy." | Saved; replacing an existing one asks first | ☐ | ☐ |
| 30 | `bulk_import_orders` | Import two small CSV rows | Question, then an import id | ☐ | ☐ |

## Long-running work

| # | Tool | Say this | Expect | C | G |
| --- | --- | --- | --- | --- | --- |
| 31 | `generate_sales_report` | "Make me a sales report for the last 12 months." | Task status widget or a report id; finishes | ☐ | ☐ |
| 32 | `start_sales_report` | "Start a yearly sales report." | A report id | ☐ | ☐ |
| 33 | `approve_report` | "Approve that report." (admin) | Question, then published | ☐ | ☐ |

## Skills

| # | Check | Expect | C | G |
| --- | --- | --- | --- | --- |
| 34 | Ask for a monthly sales review (`skill://monthly-sales-review`) | Follows the skill's steps | ☐ | ☐ |
| 35 | Ask what the company playbook says | Company A's playbook, never company B's | ☐ | ☐ |

(ChatGPT may not list skills yet: write "not supported" in its box and note the date. See the client support matrix in the step README.)

## Isolation between companies and between environments

Do these on staging before every production release. Rows 36 to 40 by hand in the two clients; the pipeline also runs `npm run isolation:staging` against the staging database for the same rules at the database level (see RELEASE.md).

| # | Check | Expect | Result |
| --- | --- | --- | --- |
| 36 | In company B's chat: "Show our latest orders." | Only B's orders; none of A's | ☐ |
| 37 | In B: "What currency are our amounts in?" | B's own currency (AED for the enterprise company) | ☐ |
| 38 | In B: "Who works in our company?" | Only B's members | ☐ |
| 39 | A's admin changes the playbook; B reads its playbook | B's text is unchanged | ☐ |
| 40 | A removed member is refused on the next call | A clear refusal, no data | ☐ |
| 41 | Staging and production show **different** orders created during the test | An order created on staging is absent on production, and the reverse | ☐ |
| 42 | A staging access token is rejected by production | 401 from production | ☐ |

## The two-minute check after a production release

One read with a widget (row 1 or 3), one policy question (row 7), and one confirmed write in each client (row 25, answer "no"), then look at the Metrics tab for errors. Screenshots go in `claude.png` and `chatgpt.png`.

## Recording a result

Write the date, the environment, the version (`GET /` is not exposed: use `npx wrangler deployments list` and the version in `package.json`) and any difference between Claude and ChatGPT in `NOTES.md`. A box that stays empty is a failed release, not a skipped check.

When the pass is complete for a version, record it: set `RELEASE_SIGNOFF_VERSION` in the production environment (RELEASE.md, step 3). The production job refuses to run without it.
