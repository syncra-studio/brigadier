Corner Shop — small tools for orders, invoices, month-end close and a local orders page.

Data files live in data/ (or SHOP_DATA):
- products.json, customers.json, agreements.json, orders.json
- sku-aliases.json: maps retired SKU codes to newer codes (chains possible)
- payments.json: customer payments in integer pence
- returns.json: customer returns in integer pence
- closes.json: closed month records with integer-pence roll-forward and SHA-256 checksums
- archive/: legacy CSV files (tx_id,date,customer,sku,qty,unit_price_pence)
