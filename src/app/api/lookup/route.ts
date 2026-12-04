import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { stockByLocation } from "@/lib/inventory";
import { packLabel, resolveCode } from "@/lib/codes";
import { reservedByProduct } from "@/lib/sales";
import { currentUser, seesFinance } from "@/lib/session";

export const dynamic = "force-dynamic";

/** What the scanner pop-up shows for a scanned code (barcode or SKU). */
export async function GET(req: Request) {
  const me = await currentUser();
  if (!me) return new NextResponse("Sesión terminada", { status: 401 });
  const code = new URL(req.url).searchParams.get("code")?.trim() ?? "";
  const hit = code ? await resolveCode(code) : null;
  if (!hit) return NextResponse.json({ found: false, code });
  const id = hit.productId;
  const [p] = await db.select().from(products).where(eq(products.id, id));
  const per = await stockByLocation(id);
  const reserved = await Promise.all(per.map((l) => reservedByProduct(l.id)));
  const stock = per.map((l, i) => ({ location: l.name, active: l.active, qty: l.qty, available: Math.round((l.qty - (reserved[i].get(id) ?? 0)) * 1000) / 1000 }))
    .filter((l) => l.active || l.qty !== 0).map(({ active: _a, ...l }) => l);
  return NextResponse.json({
    found: true, code, pack: hit.pack ? { label: packLabel(hit.pack, p.unit), qty: hit.qty } : null,
    product: { id: p.id, sku: p.sku, name: p.name, unit: p.unit, barcode: p.barcode, active: p.active, ...(seesFinance(me) ? { priceCents: p.priceCents } : {}) },
    stock,
  });
}
