import { currentUser, requireWarehouse, seesFinance } from "@/lib/session";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { products } from "@/db/schema";
import { listSuppliers } from "@/lib/inventory";
import { nextInternalBarcode } from "@/lib/internal-barcode";
import { assertCodeFree } from "@/lib/codes";
import { InventoryError } from "@/lib/inventory";
import { productSchema, toRow } from "@/lib/product-form";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { ProductFields } from "@/components/ProductFields";

async function createProduct(formData: FormData) {
  "use server";
  const me = await requireWarehouse();
  const parsed = productSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg("/products/new", "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  let id: number;
  const row = toRow(parsed.data, seesFinance(me));
  if (row.barcode) {
    try { await assertCodeFree(row.barcode); }
    catch (e) { if (e instanceof InventoryError) redirect(msg("/products/new", "error", e.message)); throw e; }
  }
  try {
    // No factory barcode: give it an internal one so it can be scanned and labelled right away.
    [{ id }] = await db.insert(products).values({ ...row, barcode: row.barcode ?? await nextInternalBarcode() }).returning({ id: products.id });
  } catch {
    redirect(msg("/products/new", "error", "Ese SKU o código de barras ya existe"));
  }
  redirect(msg(`/products/${id}`, "ok", "Producto creado. Registra su primera compra para cargar stock e imprime su etiqueta en Etiquetas."));
}

export default async function NewProduct({ searchParams }: { searchParams: SP }) {
  await requireWarehouse();
  const sp = await searchParams;
  const fin = seesFinance(await currentUser());
  return (
    <>
      <PageHead title="Nuevo producto" />
      <Flash error={one(sp.error)} />
      <div className="card">
        <form action={createProduct} className="fields">
          <ProductFields suppliers={await listSuppliers()} finance={fin} />
          <button>Guardar producto</button>
        </form>
      </div>
    </>
  );
}
