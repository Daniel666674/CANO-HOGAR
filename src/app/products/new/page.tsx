import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { products } from "@/db/schema";
import { listSuppliers } from "@/lib/inventory";
import { productSchema, toRow } from "@/lib/product-form";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { ProductFields } from "@/components/ProductFields";

async function createProduct(formData: FormData) {
  "use server";
  const me = await requireUser();
  const parsed = productSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg("/products/new", "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  let id: number;
  try {
    [{ id }] = await db.insert(products).values(toRow(parsed.data, seesFinance(me))).returning({ id: products.id });
  } catch {
    redirect(msg("/products/new", "error", "Ese SKU o código de barras ya existe"));
  }
  redirect(msg(`/products/${id}`, "ok", "Producto creado. Registra su primera compra para cargar stock."));
}

export default async function NewProduct({ searchParams }: { searchParams: SP }) {
  await requireUser();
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
