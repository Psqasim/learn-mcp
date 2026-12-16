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
| Setup, once: load your products and suppliers, add your staff, show you how to use it | PKR 15,000 |
| Support, each month, optional: keep it running, fix faults, add products, a short monthly summary | PKR 1,500 |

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

A small client can start inside the free allowances. I would move to the paid plans before a client depends on it.

## Demo feedback

Not done yet. Nobody I spoke to has tried the app.

## Acceptance tests

To be run by the client, or by a classmate playing one. None has been run yet.

| # | In the client's words | Expected | Result |
| --- | --- | --- | --- |
| 1 | "What do we have in stock?" | The stock table, with low items marked | not run |
| 2 | "What should we reorder?" | Suggestions grouped by supplier | not run |
| 3 | "Make the order, but don't send it yet." | A draft purchase order | not run |
| 4 | "Approve that order." | It asks me to confirm before approving | not run |
| 5 | "How is the business doing?" | The dashboard with stock value and open orders | not run |
