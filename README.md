# Inventario Cano Hogar

Inventory and operations system for Cano Hogar, a textile importer and distributor
(fabric, blankets, rugs) that sells to manufacturers. TypeScript, Next.js, Postgres via Drizzle.

## How it works
Stock is never edited directly. Every change is a row in `stock_movements`
(compra, venta, devolución, ajuste, traslado). Current stock = sum of the rows.
Selling more than what exists is rejected inside a locked transaction.
Quantities allow 3 decimals (fabric by meter or kilo); units such as `und` and `rollo` only accept whole numbers.

## Sales flow (pedidos, remisiones, cartera)
1. **Pedido** (`confirmed`): reserves goods; "available" = stock − reserved by confirmed orders. No stock movement yet.
2. **Despacho:** one transaction creates the `sale` movements, assigns the next remisión number (`remision_number_seq`),
   and sets `due_date` = today (Bogotá) + the customer's credit days. Fails as a whole if any line is short.
3. **Pagos:** recorded per customer and money account (bank or cash). Each payment is allocated to the oldest open
   remisiones first (`payment_allocations`); any remainder is customer credit, applied on the next dispatch.
4. **Anular despacho** (admin) returns the goods with `return` movements and frees the allocated payments.
The system issues internal remisiones only; it never creates DIAN invoices (an external invoice number can be stored).

## Users and roles
Each person signs in with their own user. Every movement stores who recorded it.
- **Administrador:** everything, including costs, margins, money reports, backups and users.
- **Bodega:** products, stock, entries and exits, transfers, counts, labels, customers, orders and dispatch (list prices only).
  No costs, prices, balances, Cartera, Pagos or money reports
  (blocked in `src/proxy.ts` and hidden in shared pages).

The first administrator (`admin`) is created by `scripts/migrate.ts` with the password in `APP_PASSWORD`.
Change it in **Mi cuenta** after the first sign-in and create the other users in **Usuarios**.

Ready for later growth:
- **More warehouses:** every movement already has a `location_id`; transfers turn on when a second warehouse (e.g. Bodega Cali) is added.
- **Barcode:** `products.barcode` exists (unique, nullable); add the scanner input once the equipment model is confirmed.

## Modules (sidebar)
- **Principal:** Resumen (KPIs, 14-day chart, alerts), Escáner (barcode/SKU quick sale, receive, return, write-off)
- **Ventas:** Pedidos (create, dispatch, printable remisión), Clientes (credit days and limit, statement), Cartera (aging), Pagos (money accounts)
- **Inventario:** Productos (search, filters, edit, kardex, CSV import/export), Categorías, Existencias por bodega, Etiquetas (printable EAN-13 / Code 128)
- **Operaciones:** Movimientos, Compras, Devoluciones, Traslados, Ajustes y mermas, Conteo físico
- **Abastecimiento:** Por reponer (suggested order per supplier), Proveedores
- **Análisis:** Reportes (sales, margin, losses, valuation, slow movers), Análisis ABC, Precios y márgenes (bulk price change)
- **Administración:** Bodegas, Usuarios, Respaldo y datos, Ayuda

## Installable app (PWA)
The app can be installed on phones and computers ("Instalar app" in the sidebar or login, or the browser's
"Add to Home Screen"). Icons in `public/icons` come from the logo; the manifest is `src/app/manifest.ts`.
`public/sw.js` caches only static files: pages and data always come from the server (stock and balances stay live
and private), with `public/offline.html` shown when there is no connection.

## Run locally
```bash
npm install
cp .env.example .env.local   # fill DATABASE_URL, APP_PASSWORD (first admin), SESSION_SECRET
npm run db:migrate           # create tables
npm run db:seed              # optional demo data (never on production)
npm run dev
```
`npm test` runs ledger tests against `DATABASE_URL` (use a throwaway database: it inserts test rows).

## Deploy
Vercel + a Postgres database (Neon or Supabase). Set the three env vars in Vercel.
