# Manual eval results

The 25 prompts from `prompts.json`, tried by hand against the production server. A prompt passes when the expected tool is called and the expected screen (or a text answer) appears.

Run on 16 December 2026. Claude: all 25. ChatGPT: 22 of 25 (prompts 20, 21 and 22 were not run, because Claude had already approved, received and cancelled those orders; for prompt 23 the value used in ChatGPT was 70).

| # | Who | Prompt | Expected tool | Expected screen | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | What do we have in stock? | get_stock_levels | stock-table | pass | pass |
| 2 | staff | Show me what is running low. | get_stock_levels | stock-table | pass | pass |
| 3 | staff | How many Basmati Rice 5kg do we have, and what happened to it lately? | get_product | text | pass | pass |
| 4 | staff | Find everything with tea in the name. | get_stock_levels | stock-table | pass | pass |
| 5 | manager | Show only the Beverages. | get_stock_levels | stock-table | pass | pass |
| 6 | manager | What do we buy from CleanCo Supplies? | get_stock_levels | stock-table | pass | pass |
| 7 | manager | What should we reorder this week? | suggest_reorders | reorder-form | pass | pass |
| 8 | staff | Help me restock: what do I need to buy and from whom? | suggest_reorders | reorder-form | pass | pass |
| 9 | manager | How is the stockroom doing overall? | show_inventory_dashboard | inventory-dashboard | pass | pass |
| 10 | manager | Give me the key numbers: stock value, low items, open orders. | show_inventory_dashboard | inventory-dashboard | pass | pass |
| 11 | staff | Who are our suppliers and how fast do they deliver? | list_suppliers | text | pass | pass |
| 12 | manager | What are the payment terms and return policies of our suppliers? | list_suppliers | text | pass | pass |
| 13 | manager | List our purchase orders. | list_purchase_orders | text | pass | pass |
| 14 | manager | Which purchase orders are still waiting for approval? | list_purchase_orders | text | pass | pass |
| 15 | staff | Show me purchase order PO-DEMO-2. | get_purchase_order | po-card | pass | pass |
| 16 | staff | We sold 6 Sugar 1kg at the counter just now. Record it. | record_stock_movement | text | pass | pass |
| 17 | staff | A delivery note says 40 Lentils 1kg arrived. Add them to stock. | record_stock_movement | text | pass | pass |
| 18 | staff | Two bottles of Orange Juice 1L broke. Take them off the stock. | record_stock_movement | text | pass | pass |
| 19 | staff | Make a purchase order to Al-Noor Traders for 100 Basmati Rice 5kg. | create_purchase_order | text | pass | pass |
| 20 | manager | Approve purchase order PO-DEMO-3. | approve_purchase_order | text | pass | not run |
| 21 | staff | PO-DEMO-2 arrived today. Mark it received. | receive_purchase_order | text | pass | not run |
| 22 | manager | Cancel purchase order PO-DEMO-3. | cancel_purchase_order | text | pass | not run |
| 23 | manager | Reorder Tea 450g when we are down to 80 instead of 50. | update_product_rules | text | pass | pass |
| 24 | manager | Which plan are we on and how much of this month is left? | get_my_plan | plan-status | pass | pass |
| 25 | manager | Who has access to our company? | list_company_members | text | pass | pass |
