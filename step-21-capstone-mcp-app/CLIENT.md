# Client discovery and proposal: Stockroom Inventory

## Discovery

I asked small business owners how they keep track of stock today. These were short conversations (in person, by message and by voice note), not one 30-minute interview. They took place from Saturday 12 to Monday 14 December 2026. I leave names out.

My questions: what do you keep in stock, how do you know what is running out, what did it cost you the last time something ran out, how do you order from suppliers, and what would you pay each month?

| Who | What they said |
| --- | --- |
| A grocery shop in my area | "Everything is running fine. I know from experience what is left, what to order and what I have sold. I order by phone." Not interested. |
| Two or three more shops in the same area | Almost the same answer. |
| An AC and fridge parts shop (a friend's cousin) | Many small parts and a lot of stock, but "I know it myself, and I have never had a loss from not knowing." Will not pay monthly. A one-time setup is something he could think about. Not interested for now. |
| People my friends know | The same: experience tells them what is left and what to order. |
| A friend | A small shop keeps stock the way a house keeps its monthly groceries: you just know. Try agencies and bigger businesses instead. |
| Another person | Large markets already have their own systems: they scan a code, and sales and remaining stock are recorded. |
| A friend with a chicken shop | No problem at the moment. He records daily sales and expenses in the Digi Khata app, which keeps a backup and also records QR payments. He showed it to me. |
| A friend who went with me to an Odoo seminar | Odoo already does this kind of business management, and does it better. |

### What I learned

1. **A small, owner-run shop does not feel this problem.** The owner is always there and remembers the stock. Nobody I asked could name a loss.
2. **A monthly fee was refused.** A one-time setup fee was the only payment anyone was open to.
3. **Other tools exist.** Digi Khata is a popular Pakistani bookkeeping app for sales, expenses and credit. Odoo does full business management. Larger shops already have point-of-sale systems.
4. **No demand is proven.** Nobody I asked said they would use this today.

### What I changed because of it

I no longer aim at the shop where one person holds everything in their head. The next people to ask are small **distributors and wholesalers** where:

- there are many products and several suppliers,
- staff move the stock and the owner is not always there,
- an order needs someone's approval, and it matters who did what.

I have not interviewed a business like this yet, so this is a guess to test, not a finding.

## One-page proposal

**For:** a small distributor or wholesaler with staff.

**The problem to check:** the owner cannot see what is running low without asking someone, and orders are made by phone with no record of who approved them.

**What you get:** you ask in Claude or ChatGPT and the right screen appears.

- Stock levels, with low items marked
- Reorder suggestions grouped by supplier
- Purchase orders that staff draft and only a manager approves or cancels
- A dashboard: stock value, low items, open orders, best sellers
- Staff and manager roles, and a log of who did what
- Your company's data kept apart from every other company's

**Not included:** billing your customers, accounts or credit books, barcode scanning, point of sale, sending the order to the supplier (you still phone or message them), import of your product list through the chat (I load it for you), and offline use.

**What you need:** a phone or computer with internet, and a Claude or ChatGPT account that can add a custom connector.

**Trial:** first month free, so you can stop before paying.

## Price

| Item | Price |
| --- | --- |
| Setup, once: load your products and suppliers, add your staff, show you how to use it | PKR 10,000 |
| Each month: four checked weekly reorder reviews, the server kept running, faults fixed, new products and suppliers added | PKR 3,000 |

The setup-first shape comes from what I heard: monthly fees were refused. I have not yet tested these two numbers with anyone.

Companies that sign up on their own would use the product's monthly plans instead (Free, Pro at 29 USD, Team at 99 USD).

### Costs behind it

Prices checked in December 2026. Check again before quoting.

| Cost | Amount |
| --- | --- |
| Cloudflare Workers Paid plan (one account, shared by all clients) | from 5 USD a month ([pricing](https://developers.cloudflare.com/workers/platform/pricing/)) |
| Neon database | Free plan: 100 CU-hours and 1 GB per project. Launch plan: 0.106 USD per CU-hour and 0.35 USD per GB a month, no minimum ([pricing](https://neon.com/pricing)) |
| Claude or ChatGPT account | the client's own |
| My time | setup, then support |

These are **my** costs, not the client's. I run one server for all my clients, on my own Cloudflare and Neon accounts, and the monthly fee covers them. That is why one deployment can serve many companies, each kept apart by row-level security. The client pays me, and only needs a Claude or ChatGPT account of their own.

A small client fits inside the free allowances, so almost all of the PKR 3,000 is my time. I would move to the paid plans before a client depends on it.

If a client insists on owning the infrastructure, I can deploy the same server into their own Cloudflare and Neon accounts. They would then pay Cloudflare and Neon directly, and my fee would cover only setup and support.

## Demo feedback

On 17 December 2026 a classmate played the client. I ran the five prompts in Claude on the live server (production, Pro plan, the demo stockroom of 12 products) and he judged each answer. His feedback came as a written message, translated here from Roman Urdu:

- **Stock:** "I understood it at a glance: 12 products, PKR 558,400 of stock, and 4 items low. A straight, clear answer."
- **Reorder:** "A separate list for each supplier, with lead time and total, and I can change the quantity myself. This is output I can use."
- **Draft order:** "I said don't send it, and it only made drafts and sent nothing. That builds trust."
- **Approve:** "There were two orders, so instead of guessing it asked me which one. It is an extra step, but with money that is right."
- **Dashboard:** "It gave a short summary with the new numbers: stock is fine, drafts still need approving. I liked that it reminded me of the pending work at the end."

His overall verdict: 5 of 5 passed.

What this does not show: he is a classmate, not a distributor, and he did not use his own stock. It says nothing about whether a real distributor would pay for it. The shops I asked earlier did not want it.

## Acceptance tests

Run on 17 December 2026 by the classmate above.

| # | In the client's words | Expected | Result |
| --- | --- | --- | --- |
| 1 | "What do we have in stock?" | The stock table, with low items marked | passed |
| 2 | "What should we reorder?" | Suggestions grouped by supplier | passed |
| 3 | "Make the order, but don't send it yet." | A draft purchase order | passed |
| 4 | "Approve that order." | It asks me to confirm before approving | passed (it asked which of two orders first) |
| 5 | "How is the business doing?" | The dashboard with stock value and open orders | passed |
