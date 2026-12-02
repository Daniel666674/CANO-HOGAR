# Inventario Cano Hogar

Inventory system for a single business (TypeScript, Next.js, Postgres via Drizzle).

## How it works
Stock is never edited directly. Every change is a row in `stock_movements`
(compra, venta, devolución, ajuste, traslado). Current stock = sum of the rows.
Selling more than what exists is rejected inside a locked transaction.

Ready for later growth:
- **More locations:** every movement already has a `location_id`; transfers are implemented in `src/lib/inventory.ts` (`transferStock`) but the UI is off until a second location exists.
- **Barcode:** `products.barcode` exists (unique, nullable); add the scanner input once the equipment model is confirmed.

## Modules (sidebar)
- **Principal:** Resumen (KPIs, 14-day chart, alerts), Escáner (barcode/SKU quick sale, receive, return, write-off)
- **Inventario:** Productos (search, filters, edit, kardex, CSV import/export), Categorías, Existencias por sede, Etiquetas (printable EAN-13 / Code 128)
- **Operaciones:** Movimientos, Ventas, Compras, Devoluciones, Traslados, Ajustes y mermas, Conteo físico
- **Abastecimiento:** Por reponer (suggested order per supplier), Proveedores
- **Análisis:** Reportes (sales, margin, losses, valuation, slow movers), Análisis ABC, Precios y márgenes (bulk price change)
- **Administración:** Sedes, Respaldo y datos, Ayuda

## Run locally
```bash
npm install
cp .env.example .env.local   # fill DATABASE_URL, APP_PASSWORD, SESSION_SECRET
npm run db:migrate           # create tables
npm run db:seed              # optional demo data (never on production)
npm run dev
```
`npm test` runs ledger tests against `DATABASE_URL` (use a throwaway database: it inserts test rows).

## Deploy
Vercel + a Postgres database (Neon or Supabase). Set the three env vars in Vercel.
