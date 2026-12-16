import { activePacks, packLabel } from "@/lib/codes";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isWarehouse, myLocations, requireUser, seesFinance, seesPrices } from "@/lib/session";
import { InventoryError, defaultLocationId, listLocations, listStock } from "@/lib/inventory";
import { availability, createOrder, customerSummaries, dispatchOrder, listCustomers, remisionLabel } from "@/lib/sales";
import { parseAmount } from "@/lib/csv";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { PosOrder, type PosProduct } from "@/components/PosOrder";
import { allRules } from "@/lib/price-lists";
import { dispatchEvidence } from "@/lib/cameras";

import { assertLocation } from "@/lib/scope";

export const dynamic = "force-dynamic";

const num = (v: FormDataEntryValue) => Number(String(v).replace(/\s/g, "").replace(",", "."));

async function saveOrder(formData: FormData) {
  "use server";
  const me = await requireUser();
  const fin = seesFinance(me);
  const ids = formData.getAll("line_product");
  const qtys = formData.getAll("line_qty");
  const prices = formData.getAll("line_price");
  const lines = ids.map((id, i) => {
    const raw = String(prices[i] ?? "").trim();
    const price = fin && raw ? parseAmount(raw) : NaN;
    return { productId: Number(id), qty: num(qtys[i] ?? ""), unitPriceCents: Number.isFinite(price) ? Math.round(price * 100) : null };
  }).filter((l) => l.productId > 0);
  if (lines.some((l) => !(l.qty > 0))) redirect(msg("/orders/new", "error", "Revisa las cantidades: cada producto necesita una cantidad mayor que cero."));
  let id = 0;
  try {
    assertLocation(me, Number(formData.get("locationId")));
    id = await createOrder({
      customerId: Number(formData.get("customerId")), locationId: Number(formData.get("locationId")), lines,
      customerRef: String(formData.get("customerRef") ?? "").trim() || null, notes: String(formData.get("notes") ?? "").trim() || null,
      userId: me.id, allowPrices: fin, overrideCredit: fin && formData.get("overrideCredit") === "1",
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/orders/new", "error", e.message)); throw e; }
  if (formData.get("go") !== "dispatch" || !isWarehouse(me)) redirect(msg(`/orders/${id}`, "ok", "Pedido creado. La mercancía queda apartada hasta que lo despaches."));
  // "Crear y despachar": the goods leave now and the remisión is numbered, in one step.
  let n = 0, why = "";
  try { n = (await dispatchOrder({ orderId: id, userId: me.id, onlyLocationId: me.locationId })).n; } catch (e) { if (e instanceof InventoryError) why = e.message; else throw e; }
  if (why) redirect(msg(`/orders/${id}`, "error", `El pedido quedó creado pero no se pudo despachar: ${why}`));
  await dispatchEvidence(id, me.id).catch(() => 0);
  redirect(msg(`/orders/${id}`, "ok", `Despachado con ${remisionLabel(n)}. Ya puedes imprimir la remisión.`));
}

export default async function NewOrder({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const me = await requireUser();
  const fin = seesFinance(me);
  const [custs, allLocs, stock, avail, sums, defLoc0, packs, rules] = await Promise.all([listCustomers(), listLocations(), listStock(), availability(), customerSummaries(), defaultLocationId(), activePacks(), seesPrices(me) ? allRules() : Promise.resolve({})]);
  const locs = myLocations(me, allLocs), defLoc = me.locationId ?? defLoc0;
  const products: PosProduct[] = stock.filter((p) => p.active).map((p) => ({
    id: p.id, sku: p.sku, name: p.name, barcode: p.barcode, unit: p.unit, category: p.category,
    priceCents: seesPrices(me) ? p.priceCents : 0, avail: avail.get(p.id) ?? {},
  }));

  return (
    <>
      <PageHead title="Nuevo pedido" sub="Toca o escanea los productos, elige el cliente y despacha.">
        <Link className="btn ghost" href="/orders">← Pedidos</Link>
      </PageHead>
      <Flash error={one(sp.error)} />
      {custs.length === 0 ? (
        <div className="card"><p>Primero crea un cliente.</p><Link className="btn" href="/customers#nuevo">Crear cliente</Link></div>
      ) : (
        <form action={saveOrder}>
          <PosOrder products={products} rules={rules} finance={fin} prices={seesPrices(me)} canDispatch={isWarehouse(me)}
            packs={packs.map((k) => ({ code: k.barcode, productId: k.productId, qty: k.qty, label: packLabel(k, stock.find((p) => p.id === k.productId)?.unit ?? "und") }))} defaultLocation={defLoc}
            customers={custs.map((c) => ({ id: c.id, name: c.name, city: c.city, overdue: !!sums.get(c.id)?.overdue, list: c.priceListId }))}
            locations={locs.map((l) => ({ id: l.id, name: l.name }))}
            initialCustomer={numParam(sp.customer)} initialCode={one(sp.add)} restore={!!one(sp.error)} />
        </form>
      )}
    </>
  );
}
