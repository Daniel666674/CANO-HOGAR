import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { myLocations, requireWarehouse, seesFinance } from "@/lib/session";
import { InventoryError, listLocations, listSuppliers } from "@/lib/inventory";
import { createProductWithStock, type Presentation } from "@/lib/new-product";
import { assertLocation } from "@/lib/scope";
import { parseAmount } from "@/lib/csv";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { NewProductForm } from "@/components/NewProductForm";

export const dynamic = "force-dynamic";

const PRESENTATIONS: Presentation[] = ["rollo", "bulto", "unidad", "otra"];

async function createProduct(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const s = (k: string) => String(f.get(k) ?? "").trim();
  // "61.000" = sesenta y un mil, "72,5" = setenta y dos y medio; a trailing unit word is ignored.
  const n = (k: string) => {
    const t = s(k).toLowerCase().replace(/\s*(m|mts?|metros?|und|unidades|u)$/, "");
    if (!t) return undefined;
    const x = parseAmount(t);
    if (Number.isNaN(x)) throw new InventoryError(`Revisa el número en «${k}».`);
    return x;
  };
  const presentation = PRESENTATIONS.find((p) => p === s("presentation")) ?? "unidad";
  let done: { id: number; summary: string; packBarcode: string | null };
  try {
    const locationId = Number(s("locationId"));
    assertLocation(me, locationId);
    done = await createProductWithStock({
      presentation, name: s("name"), sku: s("sku"), category: s("category"), barcode: s("barcode"),
      supplierId: s("supplierId") ? Number(s("supplierId")) : null, reorderPoint: n("reorderPoint") ?? 0,
      rolls: n("rolls"), metersMode: s("metersMode") === "promedio" ? "promedio" : "fijo",
      metersPerRoll: n("metersPerRoll") ?? null, totalMeters: n("totalMeters") ?? null,
      bultos: n("bultos"), perBulto: n("perBulto"), looseUnits: n("looseUnits"),
      units: n("units"), otherUnit: s("otherUnit"),
      cost: n("cost") ?? null, price: n("price") ?? null,
      moneyPer: presentation === "rollo" ? s("moneyRollo") : presentation === "bulto" ? s("moneyBulto") : undefined,
    }, { locationId, userId: me.id, finance: seesFinance(me), reference: s("reference") });
  } catch (e) {
    if (e instanceof InventoryError) redirect(msg("/products/new", "error", e.message));
    throw e;
  }
  redirect(msg(`/products/${done.id}`, "ok", `Producto creado. Entró al inventario: ${done.summary}.${done.packBarcode ? ` El bulto tiene su propio código (${done.packBarcode}).` : ""} Imprime sus etiquetas en Etiquetas.`));
}

export default async function NewProduct({ searchParams }: { searchParams: SP }) {
  const me = await requireWarehouse();
  const sp = await searchParams;
  const [locs, suppliers, cats] = await Promise.all([
    listLocations(), listSuppliers(),
    db.execute<{ category: string }>(sql`select distinct category from products where active and category is not null and category <> '' order by category`),
  ]);
  return (
    <>
      <PageHead title="Nuevo producto" sub="Elige cómo llega (rollos, bultos o unidades), escribe cuánto llega y la app guarda el producto y su stock de una vez." />
      <Flash error={one(sp.error)} />
      <div className="card">
        <NewProductForm action={createProduct} finance={seesFinance(me)}
          locations={myLocations(me, locs.filter((l) => l.active)).map((l) => ({ id: l.id, name: l.name }))}
          suppliers={suppliers.map((x) => ({ id: x.id, name: x.name }))} categories={cats.map((c) => c.category)} />
      </div>
    </>
  );
}
