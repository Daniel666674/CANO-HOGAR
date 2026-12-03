// Demo data for local development only. Never run against production.
// Textiles sold to manufacturers: fabric by meter or kilo, blankets and rugs by unit.
import { db, sql } from "../src/db";
import { customers, locations, moneyAccounts, products, stockMovements, suppliers, users } from "../src/db/schema";
import { createOrder, dispatchOrder, registerPayment } from "../src/lib/sales";
import { addLine, createShipment, setDoc } from "../src/lib/imports";
import { importStatement } from "../src/lib/reconcile";
import { shipmentDocs } from "../src/db/schema";
import { eq } from "drizzle-orm";
import { hashPassword } from "../src/lib/password";

async function main() {
  const [loc] = await db.insert(locations).values({ name: "Bodega Medellín" }).onConflictDoNothing().returning();
  const locId = loc?.id ?? (await db.select().from(locations))[0].id;
  await db.insert(users).values([
    { name: "Administrador", username: "admin", role: "admin", passwordHash: hashPassword("demo1234") },
    { name: "Jesús Coy", username: "jesus", role: "bodega", passwordHash: hashPassword("bodega1234") },
  ]).onConflictDoNothing();
  const sup = await db.insert(suppliers).values([
    { name: "Shaoxing Textile Co.", email: "sales@shaoxing-textile.example", notes: "China · contenedores por Buenaventura" },
    { name: "Panipat Home Textiles", email: "export@panipat.example", notes: "India" },
  ]).onConflictDoNothing().returning();
  const [s1, s2] = sup;

  // sku, name, category, unit, cost, price, minimum, stock
  const items = [
    ["TEL-POL-001", "Tela polar antipilling gris", "Telas", "m", 6800, 9900, 300, 1250.5, s1],
    ["TEL-MIC-002", "Microfibra estampada 1,50 m", "Telas", "m", 4200, 6500, 500, 380, s1],
    ["TEL-SHE-003", "Sherpa crudo", "Telas", "kg", 21000, 28500, 80, 214.75, s1],
    ["TEL-JAC-004", "Jacquard tapicería azul", "Telas", "rollo", 410000, 560000, 6, 18, s1],
    ["COB-FLA-005", "Cobija flannel doble", "Cobijas", "und", 24000, 33900, 60, 240, s1],
    ["COB-COR-006", "Cobija coreana king 3 kg", "Cobijas", "und", 58000, 79000, 40, 25, s1],
    ["ALF-SHA-007", "Alfombra shaggy 1,60 × 2,30", "Alfombras", "und", 95000, 135000, 15, 31, s2],
    ["ALF-YUT-008", "Alfombra yute natural", "Alfombras", "m2", 32000, 46000, 50, 0, s2],
    ["TOA-ALG-009", "Toalla algodón 500 g", "Terminados", "paq", 52000, 69000, 20, 64, s2],
  ] as const;

  const now = Date.now();
  let n = 0;
  for (const [sku, name, category, unit, cost, price, reorder, stock, s] of items) {
    const barcode = `77091234${String(++n).padStart(5, "0")}`; // label code for scanner demos
    const [p] = await db.insert(products).values({
      sku, name, category, unit, barcode, costCents: cost * 100, priceCents: price * 100, reorderPoint: reorder, supplierId: s?.id ?? null,
    }).onConflictDoNothing().returning();
    if (!p || stock === 0) continue;
    const dec = ["m", "kg", "m2"].includes(unit);
    const bought = dec ? Math.round((stock * 1.3 + 5) * 100) / 100 : Math.round(stock * 1.3 + 5); // bought more, sold some over the last 2 weeks
    await db.insert(stockMovements).values({ productId: p.id, locationId: locId, type: "purchase", qtyChange: bought, unitCostCents: cost * 100, reference: "CONT-MSKU-2207", note: "Stock inicial", createdAt: new Date(now - 20 * 864e5) });
    let left = Math.round((bought - stock) * 100) / 100, d = 13;
    while (left > 0 && d >= 0) {
      const step = dec ? Math.round(left / 3 * 100) / 100 || left : Math.max(1, Math.round(left / 3));
      const q = Math.min(left, step);
      await db.insert(stockMovements).values({ productId: p.id, locationId: locId, type: "sale", qtyChange: -q, unitCostCents: cost * 100, unitPriceCents: price * 100, reference: "REM-" + (300 + d), createdAt: new Date(now - d * 864e5 - (d % 5) * 3.6e6) });
      left = Math.round((left - q) * 100) / 100; d -= 1 + (d % 3);
    }
    if (left > 0) await db.insert(stockMovements).values({ productId: p.id, locationId: locId, type: "sale", qtyChange: -left, unitCostCents: cost * 100, unitPriceCents: price * 100, reference: "REM-299", createdAt: new Date(now - 864e5) });
  }
  // Customers (manufacturers), bank accounts, orders and payments.
  const [admin] = await db.select().from(users).where(eq(users.username, "admin"));
  const cs = await db.insert(customers).values([
    { name: "Confecciones Andina SAS", nit: "900123456-7", contact: "Marta Gómez", phone: "300 555 0101", city: "Medellín", address: "Cra 50 # 10-20, Guayabal", creditDays: 30, creditLimitCents: 40_000_000_00 },
    { name: "Hogar Textil del Valle", nit: "805987654-1", contact: "Luis Restrepo", phone: "315 555 0202", city: "Cali", address: "Calle 15 # 32-10, Acopi", creditDays: 45 },
    { name: "Muebles Ébano", nit: "811222333-4", contact: "Paula Ríos", phone: "310 555 0303", city: "Itagüí", address: "Cl 30 # 52-15", creditDays: 0 },
    { name: "Colchones La Estrella", nit: "890444555-2", contact: "Andrés Mejía", city: "La Estrella", address: "Autopista Sur km 4", creditDays: 60 },
  ]).onConflictDoNothing().returning();
  await db.insert(moneyAccounts).values([{ name: "Bancolombia corriente", kind: "banco" }, { name: "Davivienda ahorros", kind: "banco" }, { name: "Caja Medellín", kind: "caja" }]).onConflictDoNothing();
  if (cs.length === 4 && admin) {
    const ps = new Map((await db.select().from(products)).map((p) => [p.sku, p.id]));
    const mk = (c: number, lines: [string, number][]) => createOrder({ customerId: cs[c].id, locationId: locId, userId: admin.id, allowPrices: true, lines: lines.map(([sku, qty]) => ({ productId: ps.get(sku)!, qty })) });
    const back = async (id: number, days: number) => sql`update orders set dispatched_at = now() - make_interval(days => ${days}::int), due_date = due_date - ${days}::int where id = ${id}`;
    const o1 = await mk(0, [["TEL-POL-001", 220.5], ["COB-FLA-005", 40]]); await dispatchOrder({ orderId: o1, userId: admin.id, vehicle: "TKL-482", driver: "Carlos" }); await back(o1, 52);
    const o2 = await mk(1, [["TEL-SHE-003", 35.25], ["ALF-SHA-007", 4]]); await dispatchOrder({ orderId: o2, userId: admin.id, invoiceNumber: "FE-1043", docType: "factura" }); await back(o2, 20);
    const o3 = await mk(3, [["TEL-JAC-004", 3]]); await dispatchOrder({ orderId: o3, userId: admin.id }); await back(o3, 5);
    await mk(2, [["TEL-MIC-002", 120], ["TOA-ALG-009", 6]]);
    await mk(0, [["COB-COR-006", 10], ["TEL-POL-001", 80]]);
    const [acc] = await db.select().from(moneyAccounts).where(eq(moneyAccounts.name, "Bancolombia corriente"));
    await registerPayment({ customerId: cs[0].id, amountCents: 1_000_000_00, receivedOn: new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10), method: "transferencia", accountId: acc.id, reference: "TRF 88231", userId: admin.id });
  }
  // Containers: one at port with the invoice missing and 3 days left, one at sea; bank statement lines.
  if (admin && s1 && s2) {
    const iso = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
    const ps = new Map((await db.select().from(products)).map((p) => [p.sku, p.id]));
    const c1 = await createShipment({ container: "MSKU 220781-4", supplierId: s1.id, origin: "China", blNumber: "SHA-BUN-55120", arrivedOn: iso(-12), locationId: locId, userId: admin.id, notes: "Agente: Aduanas del Pacífico" });
    for (const d of await db.select().from(shipmentDocs).where(eq(shipmentDocs.shipmentId, c1))) if (d.kind !== "invoice") await setDoc(d.id, { receivedOn: iso(-8), number: d.kind === "bl" ? "SHA-BUN-55120" : null });
    await addLine(c1, ps.get("TEL-POL-001")!, 1800, 620000);
    await addLine(c1, ps.get("COB-FLA-005")!, 300, 2150000);
    await addLine(c1, ps.get("COB-COR-006")!, 120, null);
    await sql`update shipments set freight_cents = 320000000, duties_cents = 480000000 where id = ${c1}`;
    const c2 = await createShipment({ container: "TGHU 884512-0", supplierId: s2.id, origin: "India", eta: iso(10), locationId: locId, userId: admin.id });
    await addLine(c2, ps.get("ALF-SHA-007")!, 60, null);
    await addLine(c2, ps.get("ALF-YUT-008")!, 400, null);
    const [acc] = await db.select().from(moneyAccounts).where(eq(moneyAccounts.name, "Bancolombia corriente"));
    await importStatement(acc.id, [
      { postedOn: iso(-9), description: "TRANSF CONFECCIONES ANDINA", reference: "88231", amountCents: 1_000_000_00 },
      { postedOn: iso(-3), description: "CONSIG HOGAR TEXTIL VALLE", reference: "4471", amountCents: 3_500_000_00 },
      { postedOn: iso(-2), description: "ABONO INTERESES", reference: "", amountCents: 12_430_00 },
    ], admin.id);
  }
  console.log("Seed listo · usuarios: admin / demo1234 y jesus / bodega1234");
  await sql.end();
}
main();
