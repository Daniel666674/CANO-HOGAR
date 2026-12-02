import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { products } from "@/db/schema";

const schema = z.object({
  sku: z.string().trim().min(1), name: z.string().trim().min(1),
  category: z.string().trim().optional(), unit: z.string().trim().min(1).default("und"),
  cost: z.coerce.number().min(0), price: z.coerce.number().min(0), reorderPoint: z.coerce.number().int().min(0),
});

async function createProduct(formData: FormData) {
  "use server";
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/products/new?error=Revisa+los+datos");
  const d = parsed.data;
  try {
    await db.insert(products).values({
      sku: d.sku, name: d.name, category: d.category || null, unit: d.unit,
      costCents: Math.round(d.cost * 100), priceCents: Math.round(d.price * 100), reorderPoint: d.reorderPoint,
    });
  } catch {
    redirect("/products/new?error=Ese+SKU+ya+existe");
  }
  redirect("/products");
}

export default async function NewProduct({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <>
      <h1>Nuevo producto</h1>
      <div className="card">
        {error && <p className="error">{error}</p>}
        <form action={createProduct} className="grid">
          <label>SKU<input name="sku" required /></label>
          <label>Nombre<input name="name" required /></label>
          <label>Categoría<input name="category" /></label>
          <label>Unidad<input name="unit" defaultValue="und" required /></label>
          <label>Costo (COP)<input name="cost" type="number" min="0" step="any" defaultValue="0" required /></label>
          <label>Precio (COP)<input name="price" type="number" min="0" step="any" defaultValue="0" required /></label>
          <label>Stock mínimo<input name="reorderPoint" type="number" min="0" defaultValue="0" required /></label>
          <button>Guardar</button>
        </form>
      </div>
    </>
  );
}
