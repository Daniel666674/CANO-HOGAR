import { NextResponse } from "next/server";
import { currentUser, isWarehouse } from "@/lib/session";
import { getLayout, liveActivity, twinStock } from "@/lib/twin";

export const dynamic = "force-dynamic";

/** Bodega virtual, live: where Sofía and the team are working (and, with stock=1, what each rack holds). */
export async function GET(req: Request) {
  const me = await currentUser();
  if (!me) return new NextResponse("Sesión terminada", { status: 401 });
  if (!isWarehouse(me)) return new NextResponse("Sin permiso", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const l = Number(sp.get("l"));
  if (!Number.isInteger(l) || l <= 0) return new NextResponse("Bodega no válida", { status: 400 });
  if (me.locationId && me.locationId !== l) return new NextResponse("Sin permiso", { status: 403 });
  const { layout } = await getLayout(l);
  const [live, stock] = await Promise.all([liveActivity(l, layout), sp.get("stock") === "1" ? twinStock(l, layout) : null]);
  return NextResponse.json({ ...live, stock }, { headers: { "cache-control": "no-store" } });
}
