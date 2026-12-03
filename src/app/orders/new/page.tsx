import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, seesFinance } from "@/lib/session";
import { InventoryError, defaultLocationId, listLocations, listStock } from "@/lib/inventory";
import { availability, createOrder, customerSummaries, listCustomers } from "@/lib/sales";
import { parseAmount } from "@/lib/csv";
import { money } from "@/lib/format";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { OrderLinesInput, type PickProduct } from "@/components/OrderLinesInput";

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
    id = await createOrder({
      customerId: Number(formData.get("customerId")), locationId: Number(formData.get("locationId")), lines,
      customerRef: String(formData.get("customerRef") ?? "").trim() || null, notes: String(formData.get("notes") ?? "").trim() || null,
      userId: me.id, allowPrices: fin, overrideCredit: fin && formData.get("overrideCredit") === "1",
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/orders/new", "error", e.message)); throw e; }
  redirect(msg(`/orders/${id}`, "ok", "Pedido creado. La mercancía queda apartada hasta que lo despaches."));
}

export default async function NewOrder({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const me = await requireUser();
  const fin = seesFinance(me);
  const [custs, locs, stock, avail, sums, defLoc] = await Promise.all([listCustomers(), listLocations(), listStock(), availability(), customerSummaries(), defaultLocationId()]);
  const pre = numParam(sp.customer);
  const preC = custs.find((c) => c.id === pre);
  const s = preC ? sums.get(preC.id) : undefined;
  const products: PickProduct[] = stock.filter((p) => p.active).map((p) => ({
    id: p.id, sku: p.sku, name: p.name, barcode: p.barcode, unit: p.unit, priceCents: fin ? p.priceCents : 0, avail: avail.get(p.id) ?? {},
  }));
  const locIds = [defLoc, ...locs.map((l) => l.id).filter((id) => id !== defLoc)];

  return (
    <>
      <PageHead title="Nuevo pedido" sub="Aparta la mercancía para un cliente. No sale de la bodega hasta que lo despaches.">
        <Link className="btn ghost" href="/orders">← Pedidos</Link>
      </PageHead>
      <Flash error={one(sp.error)} />
      {custs.length === 0 ? (
        <div className="card"><p>Primero crea un cliente.</p><Link className="btn" href="/customers#nuevo">Crear cliente</Link></div>
      ) : (
        <form action={saveOrder} className="card">
          {fin && s && (s.overdue > 0 || (preC?.creditLimitCents != null && s.open > preC.creditLimitCents)) && (
            <div className="flash error" style={{ marginBottom: 14 }}>
              {s.overdue > 0 && <>Este cliente tiene {money(s.overdue)} vencidos (el más antiguo hace {s.max_days} días). </>}
              {preC?.creditLimitCents != null && s.open > preC.creditLimitCents && <>Ya superó su cupo de {money(preC.creditLimitCents)}. </>}
              Puedes crear el pedido de todas formas.
            </div>
          )}
          <div className="fields">
            <label>Cliente
              <select name="customerId" required defaultValue={preC?.id ?? ""}>
                <option value="" disabled>— Elegir cliente —</option>
                {custs.map((c) => {
                  const x = sums.get(c.id);
                  return <option key={c.id} value={c.id}>{c.name}{c.city ? ` · ${c.city}` : ""}{fin && x?.overdue ? " · tiene vencidos" : ""}</option>;
                })}
              </select>
            </label>
            <label>Despachar desde
              <select name="locationId" defaultValue={defLoc}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </label>
            <label>Orden de compra del cliente<input name="customerRef" placeholder="Opcional" /></label>
            <label>Notas para bodega<input name="notes" placeholder="Ej. entregar en portería 2" /></label>
          </div>
          <h2 style={{ marginTop: 18 }}>Productos</h2>
          <OrderLinesInput products={products} locationIds={locIds} finance={fin} initialCode={one(sp.add)} />
          {fin && <label className="row-check" style={{ marginTop: 12 }}><input type="checkbox" name="overrideCredit" value="1" /> Autorizar sobrecupo (si el pedido supera el cupo de crédito del cliente)</label>}
          <div style={{ marginTop: 16, display: "flex", gap: 10 }}>
            <button>Crear pedido</button>
            <Link className="btn ghost" href="/orders">Cancelar</Link>
          </div>
        </form>
      )}
    </>
  );
}
