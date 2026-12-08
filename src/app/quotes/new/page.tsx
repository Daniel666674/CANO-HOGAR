import { activePacks, packLabel } from "@/lib/codes";
import Link from "next/link";
import { redirect } from "next/navigation";
import { myLocations, requireUser, seesFinance, seesPrices } from "@/lib/session";
import { InventoryError, defaultLocationId, listLocations, listStock } from "@/lib/inventory";
import { availability, customerSummaries, listCustomers } from "@/lib/sales";
import { parseAmount } from "@/lib/csv";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { PosOrder, type PosProduct } from "@/components/PosOrder";
import { allRules } from "@/lib/price-lists";
import { createQuote, quoteLabel } from "@/lib/quotes";
import { getAllSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

const num = (v: FormDataEntryValue) => Number(String(v).replace(/\s/g, "").replace(",", "."));

async function saveQuote(formData: FormData) {
  "use server";
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const fin = seesFinance(me);
  const ids = formData.getAll("line_product"), qtys = formData.getAll("line_qty"), prices = formData.getAll("line_price");
  const lines = ids.map((id, i) => {
    const raw = String(prices[i] ?? "").trim();
    const price = fin && raw ? parseAmount(raw) : NaN;
    return { productId: Number(id), qty: num(qtys[i] ?? ""), unitPriceCents: Number.isFinite(price) ? Math.round(price * 100) : null };
  }).filter((l) => l.productId > 0);
  if (lines.some((l) => !(l.qty > 0))) redirect(msg("/quotes/new", "error", "Revisa las cantidades: cada producto necesita una cantidad mayor que cero."));
  let id = 0;
  try {
    id = await createQuote({
      customerId: Number(formData.get("customerId")), lines, validDays: Number(formData.get("validDays") || 15),
      notes: String(formData.get("notes") ?? "").trim() || null, userId: me.id, allowPrices: fin,
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/quotes/new", "error", e.message)); throw e; }
  redirect(msg(`/quotes/${id}`, "ok", `${quoteLabel(id)} lista. Envíala por WhatsApp: el cliente la abre en su celular y puede aceptarla ahí mismo.`));
}

export default async function NewQuote({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const fin = seesFinance(me);
  const [custs, allLocs, stock, avail, sums, defLoc0, packs, rules, s] = await Promise.all([listCustomers(), listLocations(), listStock(), availability(), customerSummaries(), defaultLocationId(), activePacks(), allRules(), getAllSettings()]);
  const locs = myLocations(me, allLocs), defLoc = me.locationId ?? defLoc0;
  const products: PosProduct[] = stock.filter((p) => p.active).map((p) => ({
    id: p.id, sku: p.sku, name: p.name, barcode: p.barcode, unit: p.unit, category: p.category, priceCents: p.priceCents, avail: avail.get(p.id) ?? {},
  }));
  return (
    <>
      <PageHead title="Nueva cotización" sub="Elige el cliente y los productos. Los precios salen de su lista; nada se aparta hasta que sea pedido.">
        <Link className="btn ghost" href="/quotes">← Cotizaciones</Link>
      </PageHead>
      <Flash error={one(sp.error)} />
      {custs.length === 0 ? (
        <div className="card"><p>Primero crea un cliente.</p><Link className="btn" href="/customers#nuevo">Crear cliente</Link></div>
      ) : (
        <form action={saveQuote}>
          <PosOrder mode="quote" validDays={s.quote_valid_days} products={products} rules={rules} finance={fin} prices canDispatch={false}
            packs={packs.map((k) => ({ code: k.barcode, productId: k.productId, qty: k.qty, label: packLabel(k, stock.find((p) => p.id === k.productId)?.unit ?? "und") }))} defaultLocation={defLoc}
            customers={custs.map((c) => ({ id: c.id, name: c.name, city: c.city, overdue: !!sums.get(c.id)?.overdue, list: c.priceListId }))}
            locations={locs.map((l) => ({ id: l.id, name: l.name }))}
            initialCustomer={numParam(sp.customer)} restore={!!one(sp.error)} />
        </form>
      )}
    </>
  );
}
