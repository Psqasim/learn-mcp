# Distribution: Stockroom sales assistant

Preparation for the Claude Connectors Directory and ChatGPT's plugin directory. Nothing has been submitted. The rules below were read on 2026-12-11 from [Claude: submission](https://claude.com/docs/connectors/building/submission) and [OpenAI: plugin guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines); read them again before submitting.

## Plans

| Plan | Price a month | Units a month | Sales reports and bulk imports |
| --- | --- | --- | --- |
| Free | 0 USD | 20 | no |
| Pro | 29 USD | 2,000 | yes |
| Team | 99 USD | 10,000 | yes |

A tool call is 1 unit, a dashboard 5, a bulk import or a short report 25, a report over more than half a year 500. `get_my_plan`, `upgrade_plan` and the two status tools cost nothing. Counts are per company and start again on the first of each month (UTC). The prices are a teaching example: they have not been checked against real Cloudflare and Neon bills.

## Where payment happens

| Setting | `UPGRADE_LINKS=on` (default: custom connector) | `UPGRADE_LINKS=off` (a ChatGPT listing) |
| --- | --- | --- |
| Limits enforced | yes | yes |
| `upgrade_plan` tool | listed | not listed |
| Link in a refusal | Stripe Checkout, for an owner or admin | none |
| `get_my_plan` | plan, usage, no checkout | usage and limit only: no plan name, no price |

OpenAI's guidelines (section 5.1) allow commerce for physical goods only: a plugin must not display subscription plans, start subscriptions, promote upgrades or link to checkout. `off` removes the tool and the links, and `get_my_plan` then shows only usage and the limit, not a plan name. A refusal at the limit still says which plan the company is on, because OpenAI allows explaining that a feature is unavailable on the current plan; whether that wording passes review is not known.

## Claude Connectors Directory

| Requirement | State |
| --- | --- |
| Remote server over HTTPS | done once deployed |
| OAuth 2.0 | done (Better Auth, PKCE, client metadata documents and dynamic registration) |
| Every tool has a title and read-only or destructive hints | done |
| Tool names of 64 characters or fewer | done |
| MCP Apps screenshots: 3 to 5 PNGs, at least 1000 px wide, app response only, with each prompt given separately | missing |
| Widgets: theming from the host, light and dark | done; touch target size and contrast not measured |
| Allowed link URIs (`https://checkout.stripe.com` is Stripe's, not ours) | not applicable: entries must be our own domains, so the client asks before opening |
| Documentation URL with setup and usage | missing |
| Privacy policy URL | draft below, not published |
| Support contact, icon, URL slug | missing |
| Listing: name, one-liner (200), description (2,000), 1 to 5 categories | draft below |
| Compliance acknowledgements, including financial transactions | to be answered at submission |
| Submitting account | Pro, Max, Ultra, Team or Enterprise (a Free account cannot submit); on Team and Enterprise an Owner submits, and on Enterprise an Owner can give another member the Directory permission. To be checked ([source](https://claude.com/docs/directory/publish)) |
| Every tool run once through the Inspector or a custom connector | to be done on the listed version |

## ChatGPT plugin directory

| Requirement | State |
| --- | --- |
| Verified developer in the OpenAI dashboard | missing |
| No selling, plans display, upsell or checkout link | `UPGRADE_LINKS=off` on a separate deployment |
| `readOnlyHint`, `destructiveHint`, `openWorldHint` set on every tool | to be checked: read tools do not all state `destructiveHint` |
| Published privacy policy | draft below |
| Reviewer account with sample data, working without MFA approval, email or SMS codes, magic links or a private network. Credentials go in the dashboard's review form, never in the repository | **at risk**: sign-in is Google only. OpenAI's page does not mention Google, but a Google account may ask for a second step; not tried |
| 5 positive and 3 negative test cases (scenario, prompt, expected tools, expected result or refusal), each run with the reviewer account | missing |
| Video walkthrough of the test cases, at a URL the reviewers can open | missing |
| Domain verification: a plain-text challenge at `/.well-known/openai-apps-challenge` | missing |
| Submitted by an organization owner or a member with Apps Management Write; release notes | to be checked |
| Listing fields: display name and short description of 30 characters each, long description of 4,000 | the Claude listing draft below is longer than 30 characters for its one-liner, so the ChatGPT one must be written separately |
| Plans, pricing or upgrades not shown (section 5.1) | `UPGRADE_LINKS=off` on a separate deployment, and no plan name in `get_my_plan`; the wording of a limit refusal is untested |
| Not a trial or demo product | **blocker**: the data is sample data for a fictional company |
| Works on desktop and mobile | desktop tested; mobile not tested |
| Name and description with no pricing or promotion | draft below |

## Listing draft

- **Name:** Stockroom Sales
- **One-liner:** Ask about your company's orders, customers and sales, and record new orders.
- **Description:** Stockroom Sales is the sales back office for small distributors and retailers. Ask what sold, who is buying and how this month compares with last, see it as a dashboard, record orders through a form, import a spreadsheet of orders, and build yearly reports that an admin approves. Each company sees only its own data.
- **Categories:** Business, Productivity.

## Reviewer test account plan

1. Add an email-and-password sign-in for reviewer accounts only (needed for ChatGPT; not built).
2. Create the company "Stockroom Review" with the sample data and a Pro plan paid in Stripe test mode, so every tool is available.
3. Create one admin and one member, so both roles can be checked.
4. Give the credentials through the directory's own field for them, never in this repository.
5. Reset the company's sample data after each review.

## Screenshots needed

1. The sales dashboard for "How are sales this month?"
2. The orders table for "Show me recent orders."
3. The order form for "I want to record an order."
4. The sales chart for "Show sales by product."
5. The plan screen for "What plan are we on?" (Claude only).

## Privacy policy (draft)

**What we store.** Your name and email address from Google sign-in; the company you belong to and your role; the sales data your company records (customers, products, orders, policies, reports); an audit log of each tool call (who, which tool, when and the outcome, never the arguments or results); your company's plan, monthly usage count and Stripe session and subscription IDs.

**What we do not store.** Card details (Stripe collects them on its own pages) and your conversation with the assistant.

**Why.** To sign you in, to answer your requests, to keep companies apart, to enforce plan limits and to investigate misuse.

**Who receives it.** Cloudflare (hosting and sign-in data), Neon (business database), Stripe (payment, test mode), Google (sign-in). Text you search is turned into embeddings on Cloudflare Workers AI. The AI app you connect (Claude or ChatGPT) receives the results of the tools it calls, under its own privacy policy. We do not sell data or use it for advertising.

**How long.** For as long as your company has an account. Deletion is on request; there is no self-service deletion yet.

**Your choices.** Ask for a copy, a correction or deletion at the support address (to be added). Disconnect the app in Claude or ChatGPT at any time.

## Terms (draft)

1. Stockroom Sales is provided to companies; the person connecting confirms they may act for the company.
2. Each plan has a monthly limit. Work beyond it is refused, not billed.
3. Paid plans renew monthly until cancelled; when one ends the company moves to Free, and queued reports and imports stop.
4. Your company owns its data. Do not store card numbers, health data or government IDs in it.
5. Answers from an AI assistant can be wrong: check figures before acting on them.
6. We may suspend an account that attacks the service or other companies.
7. These terms are a draft for a teaching project and have had no legal review.

## Still missing before a submission

1. A public documentation page, a published privacy policy and terms, a support address and an icon.
2. The listing screenshots.
3. A reviewer sign-in that needs no second step, and a real product rather than sample data.
4. A separate `UPGRADE_LINKS=off` deployment for ChatGPT, with its own domain verification.
5. All three annotation hints stated on every tool.
6. Developer verification with OpenAI, the eight test cases and the video, and a paid Claude account in the role that may submit.
7. A legal review, and Stripe live mode (this project is test mode only and refuses a live key).
