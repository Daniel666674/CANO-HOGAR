// Repairs the «tela embosada» unification: the owner wants exactly two products, in rolls and without colors:
// «Tela embosada 1 cm» and «Tela embosada 2 cm». Every original color product came in with one «Stock inicial»
// movement created right after the product itself, so each roll goes back to the right thickness exactly.
// All or nothing: if anything does not add up, nothing is changed and the reason is returned.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  adjustmentRequests, customerReturns, orderLines, productCostHistory, products, purchaseOrderLines, quoteLines, shipmentLines, stockMovements,
} from "../src/db/schema";
import { nextInternalBarcode } from "../src/lib/internal-barcode";

const thickness = (name: string, category: string | null) => {
  const t = `${name} ${category ?? ""}`.toLowerCase().replace(/\s+/g, " ");
  const one = /\b1 ?cm\b/.test(t), two = /\b2 ?cm\b/.test(t);
  return one && !two ? 1 : two && !one ? 2 : /\b1 ?cm\b/.test(name.toLowerCase()) ? 1 : /\b2 ?cm\b/.test(name.toLowerCase()) ? 2 : 0;
};

class Stop extends Error {}

export async function repairEmbosada(o: { sku: string; rolloSku: string; userId?: number | null }) {
  try {
    return await db.transaction(async (tx) => {
      const [main] = await tx.select().from(products).where(eq(products.sku, o.sku)).for("update");
      const [rollo] = await tx.select().from(products).where(eq(products.sku, o.rolloSku)).for("update");
      if (!main || !rollo) throw new Stop(`no encontré ${o.sku} y ${o.rolloSku}`);
      const both = [main.id, rollo.id];
      // Documents that would have to be split by hand: stop if there are any.
      for (const [name, t] of [["pedidos", orderLines], ["cotizaciones", quoteLines], ["contenedores", shipmentLines], ["órdenes de compra", purchaseOrderLines],
        ["devoluciones", customerReturns], ["ajustes pendientes", adjustmentRequests]] as const) {
        const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(t).where(inArray(t.productId, both));
        if (r.n) throw new Stop(`hay ${r.n} líneas de ${name} con estos productos: se separan a mano`);
      }
      const sources = await tx.select().from(products).where(inArray(products.mergedInto, both));
      if (!sources.length) throw new Stop("no hay productos unificados en estos");
      const bad = sources.find((s) => !thickness(s.name, s.category));
      if (bad) throw new Stop(`no sé el grosor de «${bad.name}»`);
      const moves = await tx.select().from(stockMovements).where(inArray(stockMovements.productId, both));
      // Each movement → the original product created just before it (its «Stock inicial»).
      const byTime = [...sources].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const owner = new Map<number, typeof sources[number]>();
      for (const m of moves) {
        if (m.note !== "Stock inicial" || m.type !== "purchase") throw new Stop(`el movimiento ${m.id} no es un stock inicial (${m.type}, ${m.note ?? ""})`);
        const p = [...byTime].reverse().find((s) => s.createdAt.getTime() <= m.createdAt.getTime());
        if (!p || m.createdAt.getTime() - p.createdAt.getTime() > 2_000) throw new Stop(`no encontré el producto del movimiento ${m.id}`);
        if ([...owner.values()].includes(p)) throw new Stop(`dos movimientos para «${p.name}»`);
        owner.set(m.id, p);
      }
      const total = (n: 1 | 2) => moves.filter((m) => thickness(owner.get(m.id)!.name, owner.get(m.id)!.category) === n).reduce((t, m) => t + Number(m.qtyChange), 0);
      const one = total(1), two = total(2);
      const now = moves.reduce((t, m) => t + Number(m.qtyChange), 0);
      if (Math.abs(one + two - now) > 1e-9) throw new Stop("los totales no cuadran");

      // The two products: «rollo» becomes 1 cm, the main one 2 cm (no colors, in rolls).
      const clash = await tx.select({ id: products.id, sku: products.sku }).from(products)
        .where(and(inArray(products.sku, [`${o.sku}-1CM`, `${o.sku}-2CM`]), sql`${products.id} not in (${rollo.id}, ${main.id})`));
      if (clash.length) throw new Stop(`la referencia ${clash[0].sku} ya existe`);
      const target = { 1: rollo, 2: main } as const;
      for (const m of moves) {
        const to = target[thickness(owner.get(m.id)!.name, owner.get(m.id)!.category) as 1 | 2].id;
        if (to !== m.productId) await tx.update(stockMovements).set({ productId: to }).where(eq(stockMovements.id, m.id));
      }
      for (const s of sources) {
        const to = target[thickness(s.name, s.category) as 1 | 2].id;
        if (s.mergedInto !== to) await tx.update(products).set({ mergedInto: to }).where(eq(products.id, s.id));
      }
      // A cost typed by hand on an original product follows it; the unification averages stay where they were.
      const manual = await tx.select().from(productCostHistory).where(and(inArray(productCostHistory.productId, both), sql`${productCostHistory.ref} = 'Edición manual'`));
      const cost = { 1: 0, 2: 0 };
      const units = { 1: 0, 2: 0 };
      for (const m of moves) { const n = thickness(owner.get(m.id)!.name, owner.get(m.id)!.category) as 1 | 2; units[n] += Number(m.qtyChange); }
      if (manual.length === 1 && main.costCents > 0) {
        // The one product with a cost: the unification average × all units = its cost × its units.
        const valued = Math.round(main.costCents * now);
        const its = moves.find((m) => Math.abs(Number(m.qtyChange) * manual[0].newCents - valued) <= now);
        if (its) {
          const n = thickness(owner.get(its.id)!.name, owner.get(its.id)!.category) as 1 | 2;
          cost[n] = Math.round((Number(its.qtyChange) * manual[0].newCents) / units[n]);
          await tx.update(productCostHistory).set({ productId: target[n].id }).where(eq(productCostHistory.id, manual[0].id));
        }
      }
      for (const n of [1, 2] as const) {
        const p = target[n];
        if (p.costCents !== cost[n]) await tx.insert(productCostHistory).values({ productId: p.id, oldCents: p.costCents, newCents: cost[n], ref: "Tela embosada separada por grosor", userId: o.userId ?? null });
        await tx.update(products).set({
          name: `Tela embosada ${n} cm`, sku: `${o.sku}-${n}CM`, category: `Tela embosada ${n} cm`, unit: "rollo", active: true, mergedInto: null, mergedAt: null,
          costCents: cost[n], barcode: p.barcode ?? await nextInternalBarcode(),
        }).where(eq(products.id, p.id));
      }
      return `Tela embosada 1 cm (${rollo.id}, ${o.sku}-1CM): ${one} rollos de ${sources.filter((s) => thickness(s.name, s.category) === 1).length} colores · `
        + `Tela embosada 2 cm (${main.id}, ${o.sku}-2CM): ${two} rollos de ${sources.filter((s) => thickness(s.name, s.category) === 2).length} colores`;
    });
  } catch (e) {
    if (e instanceof Stop) return `NO SE HIZO NADA: ${e.message}`;
    throw e;
  }
}
