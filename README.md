# Inventario Cano Hogar

Inventory system for a single business (TypeScript, Next.js, Postgres via Drizzle).

## How it works
Stock is never edited directly. Every change is a row in `stock_movements`
(compra, venta, devolución, ajuste, traslado). Current stock = sum of the rows.
Selling more than what exists is rejected inside a locked transaction.

Ready for later growth:
- **More locations:** every movement already has a `location_id`; transfers are implemented in `src/lib/inventory.ts` (`transferStock`) but the UI is off until a second location exists.
- **Barcode:** `products.barcode` exists (unique, nullable); add the scanner input once the equipment model is confirmed.

## Run locally
```bash
npm install
cp .env.example .env.local   # fill DATABASE_URL, APP_PASSWORD, SESSION_SECRET
npm run db:migrate           # create tables
npm run db:seed              # optional sample data
npm run dev
```
`npm test` runs ledger tests against `DATABASE_URL` (use a throwaway database: it inserts test rows).

## Deploy
Vercel + a Postgres database (Neon or Supabase). Set the three env vars in Vercel.
