---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/mcp": minor
"@talajs/admin": minor
---

Payment types: the cashier picks how the customer pays, and reports tell them apart.

- **Payment types** (`/payment-types`): each business lists the ways it takes money outside Tala, such as its own card terminal or a bank transfer. Every business starts with **Card**. A type can require a reference (an approval code, a transfer number). Owners manage them under Payments.
- **At the register**, after Cash, each type is a button; the payment is recorded as an external payment of that type (`paymentTypeId` on `POST /orders/{id}/payments`).
- **Every payment has a `label`**: "Cash", the type's name, or the payment module's label (Wompi, USDC). The order page, receipts, the MCP `get_order` tool and the **sales by payment method** report use it; the report has one line per type, module and cash (keys `CASH`, `type:<id>`, `provider:<id>`).
- A new payment method, `OTHER`, for types that aren't cards.
- Run `tala-db migrate` for migration `0008`: it creates "Card" for every business and files past card-terminal payments under it. Card payments recorded without a type (`external: true`) are filed under the business's matching type.
