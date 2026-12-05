# Inventario Cano Hogar

Inventory and operations system for Cano Hogar, a textile importer and distributor
(fabric, blankets, rugs) that sells to manufacturers. TypeScript, Next.js, Postgres via Drizzle.

## How it works
Stock is never edited directly. Every change is a row in `stock_movements`
(compra, venta, devolución, ajuste, traslado). Current stock = sum of the rows.
Selling more than what exists is rejected inside a locked transaction.
Sales only happen through orders and dispatch (no direct sale movement).
Product cost is a weighted average: each purchase or container receipt with a unit cost is averaged with the stock on hand.
Inactive warehouses cannot receive goods.
Quantities allow 3 decimals (fabric by meter or kilo); units such as `und` and `rollo` only accept whole numbers.

## Sales flow (pedidos, remisiones, cartera)
The **Nuevo pedido** screen is POS-style (`src/components/PosOrder.tsx`): product tiles with search and category chips, tap or scan
to add (+1), a ticket with −/+ steppers, and two buttons: **Crear y despachar** (create + dispatch in one step) or **Solo apartar**.

1. **Pedido** (`confirmed`): reserves goods. If the customer has a credit limit and open balance + new order exceeds it,
   the order is refused (an admin can tick "Autorizar sobrecupo"); "available" = stock − reserved by confirmed orders. No stock movement yet.
2. **Despacho:** one transaction creates the `sale` movements, then assigns the next remisión number (`remision_number_seq`, so a failed dispatch leaves no gap),
   and sets `due_date` = today (Bogotá) + the customer's credit days. Fails as a whole if any line is short.
3. **Pagos:** recorded per customer and money account (bank or cash). Each payment is allocated to the oldest open
   remisiones first (`payment_allocations`); any remainder is customer credit, applied on the next dispatch.
4. **Anular despacho** (admin) returns the goods at their original cost with `return` movements and frees the allocated payments.
   Payments cannot be dated in the future; voiding a payment sends its bank line back to pending in Conciliación.
The system issues internal remisiones only; it never creates DIAN invoices (an external invoice number can be stored).

## Users and roles
Each person signs in with their own user. Every movement stores who recorded it.
- **Administrador:** everything, including costs, margins, money reports, backups and users.
- **Bodega:** products, stock, entries and exits, transfers, counts, labels, customers, orders and dispatch (list prices only).
  No costs, prices, balances, Cartera, Pagos or money reports
  (blocked in `src/proxy.ts` and hidden in shared pages).
- **Vendedor:** creates orders (warehouse dispatches them), sees customers, the catalog with list prices and availability, and the scanner in read-only mode.
  Sees only their own orders; no costs, no stock movements, no purchasing. Whitelist in `canAccess` (`src/lib/auth.ts`).
- **Per-warehouse users:** any non-admin user can be limited to one warehouse (*Usuarios → Solo X*).
  Movements, counts, receipts, dispatch and returns are then checked server-side (`assertLocation` in `src/lib/scope.ts`).

The first administrator (`admin`) is created by `scripts/migrate.ts` with the password in `APP_PASSWORD`
and must set a new one at the first sign-in. Create the other users in **Usuarios** with a temporary password
(button "Generar"); they must replace it at their first sign-in.

## Sign-in security
- Passwords: scrypt hashes, 10–128 characters, no common passwords, sequences or the user's own name.
- Lockout: 5 failures for a user within 15 minutes (or 30 from one IP) blocks sign-in; an admin can unlock in **Usuarios**.
- Optional two-step verification (TOTP, Google/Microsoft Authenticator) per user in **Mi cuenta**; the secret is
  encrypted with a key derived from `SESSION_SECRET`, and codes cannot be reused.
- **Fingerprint / Face ID (passkeys, WebAuthn):** each person turns it on in **Mi cuenta** (or from the offer shown
  right after a password sign-in on a device with a fingerprint reader / Face ID / Windows Hello). The device keeps the
  private key; we store only the public key in `passkeys` (`@simplewebauthn/server`). User verification is required,
  so a passkey counts as two factors and skips the 6-digit code. Adding one needs a sign-in in the last 15 minutes or
  the password. Admins can remove a person's passkeys in **Usuarios** (lost phone); deactivating a user blocks them too.
  Code: `src/lib/passkeys.ts`, `src/lib/passkey-actions.ts`, `src/components/Passkey.tsx`.
- Sessions: signed `__Host-` cookies, 7 days by default (Configuración → Seguridad). Changing password, role or "Cerrar sesión en los demás dispositivos"
  revokes every other session (`session_version`). Deactivated users are cut off on their next request.
- Every sign-in, failure, lockout and admin action is logged in `login_events` (shown in **Usuarios** and **Mi cuenta**).
- Security headers (CSP, HSTS, frame-ancestors none, no-store for pages) in `next.config.ts`.
- Permissions are checked in `src/proxy.ts` and again on every page, action and export (re-reading the user from the DB).

Ready for later growth:
- **More warehouses:** every movement already has a `location_id`; transfers turn on when a second warehouse (e.g. Bodega Cali) is added.

## Configuración (`/settings`)
- One list of settings in `src/lib/settings.ts` (`DEFS`): label, type, default and limits. Values live in `app_settings`;
  every change goes to `setting_changes` (who, when, before → after), shown in **Historial de cambios**.
- **Empresa:** name, razón social, NIT, phone, email, address, city, payment info and remisión footer → used in the
  remisión, PDFs (pedido, remisión, estado de cuenta) and WhatsApp messages.
- **Ventas y cartera:** default credit days for new customers; days overdue before cartera turns red.
- **Inventario y compras:** adjustment approval limit, recount %, safety days, coverage days, days without sales for dead stock.
- **Seguridad:** fingerprint / Face ID on or off, require strong verification for admins (blocks the app until they add
  a passkey or the 6-digit code), session length.
- **Apariencia:** light / dark / automatic per device (cookie), for every role. **Sistema:** shortcuts and figures.

## Repeated NIT / RUT
Customers and suppliers may share a NIT / RUT (branches). The form (`TaxIdGuard`) checks before saving, comparing digits
only (900.123.456-7 = 9001234567), and asks «¿repetir el NIT / RUT?»; the server refuses an unconfirmed repeat
(`src/lib/tax-id.ts`). Saving a record without changing its NIT never asks.

## Modules (sidebar)
- **Principal:** Resumen (KPIs, 14-day chart, alerts), Alertas (everything pending in one list), Escáner (barcode/SKU lookup, movements, assign unknown codes)
- **Ventas:** Pedidos (create, dispatch, printable remisión, send PDF by WhatsApp), Clientes (credit days and limit, statement PDF), Cartera (aging, WhatsApp payment reminders), Pagos (money accounts), Conciliación (bank statement CSV upload and matching)
- **Inventario:** Productos (search, filters, edit, kardex, CSV import/export), Categorías, Existencias por bodega, Etiquetas (printable EAN-13 / Code 128)
- **Operaciones:** Movimientos, Compras, Devoluciones, Traslados, Ajustes y mermas, Conteo físico (blind count with approval)
- **Abastecimiento:** Importaciones (containers, timeline, document checklist with the 15-day deadline, costs in USD/COP, abonos, landed cost and margin, receiving), Cuentas por pagar, Por reponer (suggested order per supplier), Proveedores (type, terms, balances)
- **Análisis:** Reportes (monthly trend, margin per product, sales per customer per month, CSV export, losses, valuation, slow movers), Análisis ABC, Precios y márgenes (bulk price change)
- **Administración:** Bodegas, Usuarios, Respaldo y datos, Probar lector, Ayuda

## Barcode scanner (USB, e.g. Jaltech POS)
USB scanners act as a keyboard: they type the code fast and press Enter. `src/components/Scanner.tsx` detects
that burst (≥3 characters, under 60 ms between keys, ending in Enter or Tab) anywhere in the app:
- Cursor outside any field: a window `barcode` event is dispatched. Pages that want the code (new order, container
  receiving, physical count) call `preventDefault()`; otherwise a product card pops up (`/api/lookup`).
- Scans typed into a quantity box on those pages are taken back out of the box and treated as scans.
- Unknown codes can be assigned to a product from Escáner. `/scanner` is a test page (speed, Enter suffix, tips).

## Physical count with approval
`src/lib/counts.ts`. A count is `open` (warehouse counts on phone or computer; every change autosaves) → `submitted` →
`approved` (adjustment movements, reference `Conteo CON-0001`) or `cancelled`. Counting is blind: the counting sheet never
shows system quantities. One active count per warehouse. Each counted line stores `counted_at`; on approval the product
ends at `counted + real movements since counted_at`, so sales made while counting are kept, and corrections from another
count are not treated as real movements (two counts of the same shelf never adjust twice).

## Inventory control

- **Available / reserved / in transit**: Productos, Existencias, the product page and the scanner show stock, what confirmed orders reserve, what is left to sell, and what containers in transit or in port and open purchase orders bring.
- **Adjustments need a reason** (daño, pérdida o robo, muestra, uso interno, diferencia de conteo, corrección, sobrante). A warehouse user's adjustment worth more than the approval limit (default $500.000 at cost, *Ajustes y mermas → Reglas de control*) waits for an administrator. Ajustes shows shrinkage by reason and by person.
- **Undo a movement**: an administrator opens a movement (tap its date) and reverses it with a reason. The opposite movement is linked to the original (`reverses_id`), a transfer is undone in both warehouses, and the average cost is restored. Sales, container receipts and count adjustments are corrected where they came from.
- **Cycle counting**: counts can cover one category. *Conteo físico* lists what is due (ABC class by 90-day sales: A every 30 days, B 60, C 90). Differences above the recount % must be confirmed as recounted before approval; each approved count stores its accuracy.
- **Warehouse health** on the dashboard: turnover, days of stock, count accuracy, shrinkage this month, dead stock (no sale in 90 days).

## Smart replenishment and purchase orders

- **Por reponer** suggests what to order from real sales: daily sales over the last 90 days (shorter for new products), the supplier's lead time and what is already on the way (containers in transit or port plus open purchase orders).
  - reorder level = daily sales × (lead time + safety days), never below the product's manual minimum
  - order up to = reorder level + daily sales × cover days (defaults: 15 safety, 60 cover; *Por reponer → Cómo se calcula*)
  - the suggestion is rounded up to whole packs; **urgent** means it runs out before a new order would arrive
- **Lead time**: set per supplier (*Días de entrega*); otherwise the average of its real deliveries; otherwise 15 days national, 75 days imported. The supplier page shows lead time, fill rate and late deliveries.
- **Purchase orders** (national suppliers, `OC-00001`): created from Por reponer in one click or by hand, sent by WhatsApp, count as in transit, received in parts (never more than ordered), closed with shortfall or cancelled. Receipts are purchase movements with source `po`. Imported suppliers get a container instead.
- **Alerts**: running out / time to order, sales below cost (last 7 days), dead stock, containers arriving this week or late, purchase orders due or late.

## Home (Resumen)

Role-aware, built around "what do I do today" (`src/lib/home.ts`, `src/app/page.tsx`):
- **Para hoy**: the alerts (`src/lib/alerts.ts`, each with a `key`) grouped into one task per kind, plus orders waiting (→ picking) and today's close; worst first, each with its action button.
- **¿Cómo va el mes?** (admin): dispatched sales this month vs. the same days of last month, margin, collected, 12-week bars, and the **monthly goal** (company and per salesperson, stored in `app_settings` as `goal:company` / `goal:user:<id>`) with the amount needed per remaining day and the month-end projection.
- **Caja de los próximos 30 días** (admin): receivables by due date vs. import payables by due date and open purchase orders on their delivery date (estimated), by week, with overdue amounts apart.
- **Clientes por llamar** (overdue, by amount) and **clientes dormidos** (≥3 purchase days, silent for more than twice their usual gap and ≥14 days, nothing pending), both with WhatsApp buttons.
- **Best sellers at risk**: urgent products ranked by sales lost while a new order arrives (on hand + in transit vs. lead time).
- **Operación de hoy**: dispatch queue with "Alistar" for all, dispatched today vs. 30-day average, arrivals this week.
- Salesperson: own month and goal, own quiet customers and overdue customers, availability of their best sellers, their orders.

## Warehouse operation

- **Bins** (`product_bins`): one shelf code per product and warehouse (e.g. `A-03-2`), set on the product page or the scanner. Sorting is natural (`A-2` before `A-10`).
- **Picking** (*Alistamiento*): pick several confirmed orders; one consolidated list sorted by warehouse and bin, with packs ("2 bultos de 12 + 3 und"), per-order split, weight and volume. Printable.
- **Dispatch with scan verification**: on the order, scan each product or pack while loading; lines turn green, wrong codes are flagged, the order stores `verified_at/by`.
- **Partial dispatch / backorders**: "Sale ahora" per line. What does not leave goes to a new confirmed order (`parent_order_id`, "Saldo de PED-x") for the same customer.
- **Returns under inspection** (`customer_returns`, `DEV-00001`): nothing enters stock until reviewed. Good units return at the original sale cost; damaged units are booked as a return plus a `dano` adjustment. With a remisión, returns are capped at what it dispatched.
- **Weight and volume** per product; orders and picking lists show the load.
- **Scanner quick actions**: receive, return (to inspection), transfer, damage write-off, new order, label, count, and bin.
- **Daily close** (`daily_closes`): summary of the day (movements, dispatches, receipts, adjustments, pending work), closed with a note and a frozen snapshot; WhatsApp summary; alert for days with movement left unclosed.
- Labels: up to 5000 per print.

## Cost history and photos

- **Cost history** (`product_cost_history`): a PostgreSQL trigger logs every change of `products.cost_cents` with old/new value, user and cause (receipt, container final costing, return, manual edit). Shown to admins on the product page.
- **Photos** (`product_photos`, stored in the database): resized in the browser to 1200 px JPEG, max 8 per product, 1.5 MB each, served from `/api/photos/:id` (session required, cached). The first photo shows in lists, the scanner and orders.

## Documents by WhatsApp
`/d/<token>` serves a PDF (remisión, order confirmation or account statement, `src/lib/documents.ts`, pdf-lib) without
sign-in. The token is HMAC-signed with `SESSION_SECRET`, names one document and whether it has prices, and expires in
90 days. Buttons open `wa.me/<57 + mobile>` with the message and link; on phones "Enviar PDF" attaches the file through
the share menu. Payment reminders go through `/customers/<id>/remind` (admin only), which records them in `reminders`.
Links use `APP_URL` when set, otherwise the request host.

## Internal barcodes
Products without a factory barcode get an internal EAN-13 automatically (on create, on edit if blank, on CSV import):
`29` + 10-digit sequence (`internal_barcode_seq`) + check digit, e.g. `2900000000018`. Prefix 2 is GS1's in-store range,
so codes never collide with factory (GS1, `770…` in Colombia) barcodes; any code typed by hand is skipped.
**Etiquetas → Crear códigos internos** assigns codes to existing products in bulk. Logic in `src/lib/internal-barcode.ts`.
For retail chains that require GTINs, join GS1 Colombia (Logyca) and type those codes on the products instead.

## Packs and labels
- **Packs** (`product_packs`): a box, bale or roll of a product with its own barcode and quantity. Scanning a pack code
  adds the whole pack in Nuevo pedido, Conteo físico, Recibir contenedor and Escáner (`resolveCode` in `src/lib/codes.ts`).
  Managed in the product page under «Códigos y empaques»; deactivated packs keep their code reserved.
- **Code checks** (`src/lib/code-check.ts`, `assertCodeFree`): typed 8/12/13-digit codes must have a valid GTIN check digit,
  and a code can't be reused by another product, pack or SKU.
- **Etiquetas** is a print list: search, category, scan (USB or camera), per-item quantity, "según stock".
  The list lives in the URL (`/labels?items=p12x24,k3x2`, `src/lib/labels.ts`), so the product page and received
  containers link straight to a ready list. Max 1000 labels per print.

## Imports and bank reconciliation
- A container (`shipments`) gets three required documents (BL, packing list, commercial invoice). The clock starts
  when it arrives at port: `doc_days` (15 by default) to deliver them; alerts at 5 days left and when late.
- Receiving creates one purchase movement per product, in one transaction, at landed cost. That becomes the product cost.
- Container page tabs: Resumen and Costos y pagos (administrators only), Productos y recepción, Documentos. A timeline
  shows Pedido → Zarpe → Llegada → Levante → En bodega.

## Import costs, abonos and cuentas por pagar
- Every container cost is an item (`import_costs`) owed to a supplier, shipping line, customs agency or trucker, in
  USD or COP, with a due date. Concepts: mercancía, flete marítimo, seguro, gastos en origen, arancel, IVA, agencia,
  puerto, nacionalización, transporte, otro. The supplier invoice is entered once with its deposit % and becomes
  "Anticipo" and "Saldo" items.
- Each item takes many abonos (`import_payments`), each at the TRM actually paid. COP cost of an item = what was paid
  at the real TRM + the balance at the estimated TRM (the item's or the container's).
- Landed cost = items marked "va al costo" spread over the lines by FOB value. Import VAT is recoverable, so it is
  shown apart and not added. The summary shows cost per unit, margin and profit per product, USD exposure, how much
  the cost moves per $100 of TRM, the break-even TRM and a "what if the TRM is…" simulator.
- "Costo final en el inventario" re-applies the real cost after receiving: the difference goes to the units of that
  container still in stock. Can be run again after each abono.
- Cuentas por pagar (`/payables`, administrators): totals, overdue, next 7 and 30 days, 8-week payment flow, balance
  per beneficiary, abonos inline, recent abonos and CSV export. Overdue items and items due within 5 days are alerts.
- Proveedores have a type, country, NIT, contact, currency, payment terms, deposit % and bank details (the last three
  only for administrators), and a page with balances, containers, abonos and products.
- Official TRM: `/api/cron/trm` (Vercel Cron, 6:10 a.m. Bogotá) reads the Superintendencia Financiera dataset on
  datos.gov.co (`32sa-8pi3`), stores one row per day in `fx_rates` (Friday's TRM covers the weekend) and moves the
  estimated TRM of containers set to "Automática" (`shipments.fx_auto`). If the job has not run, opening
  Importaciones, a container or Cuentas por pagar fetches it (at most every 30 minutes). Works without CRON_SECRET
  (public data); when CRON_SECRET is set it is required. Abono forms suggest today's official TRM.
- Logic in `src/lib/import-costing.ts` (pure) and `src/lib/import-finance.ts`; tests in `scripts/test-import-finance.ts`.
- Conciliación reads a bank CSV (`,` `;` or tab; Latin-1 or UTF-8; columns found by name), keeps only credits,
  skips duplicates, and suggests customer payments with the same amount within 5 days.

## Daily email digest
`vercel.json` runs `/api/cron/digest` every day at 6:40 am Bogotá. It needs these env vars in Vercel:
`CRON_SECRET` (any long random text), `RESEND_API_KEY` (from resend.com), `DIGEST_TO` (comma-separated emails),
optional `DIGEST_FROM` (a sender on a domain verified in Resend) and `APP_URL`. Without them it sends nothing.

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
`npm test` runs ledger, sales and imports/reconciliation tests against `DATABASE_URL` (use a throwaway database: it inserts test rows).

## Deploy
Vercel + a Postgres database (Neon or Supabase). Set the three env vars in Vercel.
