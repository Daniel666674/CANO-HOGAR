// One-time data loads asked for by the business (real data, not demo data). Runs after the migrations on every
// deploy; each task runs once: its name is stored in data_tasks and it is skipped afterwards.
import { asc, eq, sql } from "drizzle-orm";
import { db, sql as pg } from "../src/db";
import { dataTasks, loginEvents, productPacks, products, users } from "../src/db/schema";
import { nextInternalBarcode } from "../src/lib/internal-barcode";
import { defaultLocationId, recordMovement, setMetersPerRoll } from "../src/lib/inventory";
import { repairEmbosada } from "./repair-embosada";

type Task = { name: string; run: () => Promise<string> };

const TASKS: Task[] = [
  {
    // 225 bultos × 80 = 18.000 cobijas already in the warehouse, at the estimated landed cost of $23.300; sold at $26.000.
    name: "2026-12-cobija-burbuja-ingreso",
    async run() {
      const [exists] = await db.select({ id: products.id }).from(products).where(sql`lower(${products.name}) = 'cobija burbuja'`).limit(1);
      if (exists) return `ya existía (producto ${exists.id}): no se cargó nada`;
      const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).orderBy(asc(users.id)).limit(1);
      let sku = "COB-BURB-001";
      for (let i = 2; (await db.select({ id: products.id }).from(products).where(eq(products.sku, sku))).length; i++) sku = `COB-BURB-${String(i).padStart(3, "0")}`;
      const [p] = await db.insert(products).values({
        sku, name: "Cobija Burbuja", category: "Cobijas", unit: "und", barcode: await nextInternalBarcode(),
        costCents: 2_330_000, priceCents: 2_600_000, reorderPoint: 0,
      }).returning();
      const [pack] = await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: 80, barcode: await nextInternalBarcode() }).returning();
      const locationId = await defaultLocationId();
      await recordMovement({
        productId: p.id, locationId, type: "purchase", quantity: 18_000, unitCostCents: 2_330_000,
        reference: "Ingreso inicial · 225 bultos × 80", note: "23.400 kg en total (104 kg por bulto, 1,3 kg por cobija)", userId: admin?.id ?? null,
      });
      return `producto ${p.id} ${sku} código ${p.barcode}, bulto ×80 código ${pack.barcode}, 18.000 und a $23.300 en bodega ${locationId}`;
    },
  },
  {
    // The owner could not sign in: his username becomes "juancano" with a temporary password (only its hash is
    // stored here; he must replace it at the first sign-in). Finds him by username or name; creates him if missing.
    name: "2026-12-juancano-acceso",
    async run() {
      const hash = "scrypt$4dc2e72d60dc7fbc9a2df062a213a54d$5519a5d9025fd640a2e50a5f180aa57e86b702c4375480757ddaccb7e3773a4c7ad62c6ef6258820a8115e5ec447b3c98af9bc6bec60c466d5843e3bd7060175";
      const find = async (w: ReturnType<typeof sql>) => (await db.select().from(users).where(w).orderBy(asc(users.id)).limit(1))[0];
      const u = (await find(sql`${users.username} = 'juancano'`))
        ?? (await find(sql`${users.username} = 'juandavid'`))
        ?? (await find(sql`lower(${users.name}) like '%juan%' and lower(${users.name}) like '%cano%'`));
      if (u) {
        await db.update(users).set({ username: "juancano", passwordHash: hash, mustChangePassword: true, active: true, role: "admin", sessionVersion: u.sessionVersion + 1 }).where(eq(users.id, u.id));
        await db.insert(loginEvents).values([{ userId: u.id, username: "juancano", event: "password_reset" }, { userId: u.id, username: "juancano", event: "unlocked" }]);
        return `usuario ${u.id} (${u.name}, antes "${u.username}") ahora "juancano", contraseña temporal, activo, administrador`;
      }
      const [n] = await db.insert(users).values({ name: "Juan David Cano", username: "juancano", role: "admin", passwordHash: hash, mustChangePassword: true }).returning();
      return `creado usuario ${n.id} "juancano" administrador con contraseña temporal`;
    },
  },
  {
    // READ ONLY: how the «tela embosada» products stand after the unifications, to repair them exactly.
    name: "2026-12-diag-embosada-1",
    async run() { try { return await diag(); } catch (e) { return `diagnóstico falló: ${(e as Error).message}`; } },
  },
  {
    // The owner wants exactly two products, in rolls and without colors: «Tela embosada 1 cm» and «Tela embosada 2 cm».
    name: "2026-12-embosada-1cm-2cm",
    async run() {
      const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).orderBy(asc(users.id)).limit(1);
      try { return await repairEmbosada({ sku: "TELA-EMBOSADA", rolloSku: "TELA-EMBOSADA-ROLLO", userId: admin?.id ?? null }); }
      catch (e) { return `NO SE HIZO NADA (error): ${(e as Error).message}`; }
    },
  },
  {
    name: "2026-12-diag-embosada-2",
    async run() { try { return await diag(); } catch (e) { return `diagnóstico falló: ${(e as Error).message}`; } },
  },
  {
    // «Colcha estampada doble» was left out of the initial inventory: 4 bultos × 30 + 42 sueltas = 162 und (confirmed
    // by the owner). Cost and price unknown, like the other colchas; the owner sets them.
    name: "2026-12-colcha-estampada-doble",
    async run() {
      const [exists] = await db.select({ id: products.id, name: products.name }).from(products)
        .where(sql`${products.mergedInto} is null and translate(lower(${products.name}), 'áéíóú', 'aeiou') like '%colcha%estampad%doble%'`).limit(1);
      if (exists) return `ya existía (producto ${exists.id} «${exists.name}»): no se cargó nada`;
      const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).orderBy(asc(users.id)).limit(1);
      let sku = "COL-EST-DOBLE";
      for (let i = 2; (await db.select({ id: products.id }).from(products).where(eq(products.sku, sku))).length; i++) sku = `COL-EST-DOBLE-${i}`;
      const [p] = await db.insert(products).values({
        sku, name: "Colcha estampada doble", category: "Colchas", unit: "und", barcode: await nextInternalBarcode(), reorderPoint: 0,
      }).returning();
      const [pack] = await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: 30, barcode: await nextInternalBarcode() }).returning();
      const locationId = await defaultLocationId();
      await recordMovement({
        productId: p.id, locationId, type: "purchase", quantity: 162,
        reference: "Ingreso inicial", note: "4 bultos × 30 + 42 sueltas (faltaba en el inventario inicial)", userId: admin?.id ?? null,
      });
      return `producto ${p.id} ${sku} código ${p.barcode}, bulto ×30 código ${pack.barcode}, 162 und en bodega ${locationId}`;
    },
  },
  {
    // The owner: the jacquard rolls vary in length; 845 rolls hold 61.000 m. Average meters per roll from that figure
    // (72,189 m), and from now on each entry with its meters blends into the average.
    name: "2026-12-jacquard-metraje-promedio",
    async run() {
      const found = await pg`select p.id, p.name, p.unit, p.meters_per_roll,
          coalesce((select sum(m.qty_change) from stock_movements m where m.product_id = p.id), 0)::float8 as qty
        from products p where p.active and p.merged_into is null and p.unit = 'rollo'
          and (translate(lower(p.name), 'áéíóú', 'aeiou') similar to '%(yacar|jacar|jacquard|jaquard|jacard|yacard)%')`;
      if (found.length !== 1) return `NO SE HIZO NADA: ${found.length} productos parecen jacquard (${found.map((f) => `${f.id} «${f.name}»`).join(", ") || "ninguno"})`;
      const p = found[0];
      const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).orderBy(asc(users.id)).limit(1);
      const avg = Math.round((61000 / 845) * 1000) / 1000;
      await db.update(products).set({ unit: "rollo", metersAvg: true }).where(eq(products.id, p.id));
      await setMetersPerRoll(db, p.id, p.meters_per_roll == null ? null : Number(p.meters_per_roll), avg, p.qty, "Dato del dueño: 61.000 m en 845 rollos", admin?.id ?? null);
      return `producto ${p.id} «${p.name}» (antes unidad ${p.unit}): metraje promedio ${avg} m por rollo · hoy tiene ${p.qty} rollos ≈ ${Math.round(p.qty * avg)} m`;
    },
  },
];

async function diag() {
      const ps = await pg`select p.id, p.sku, p.name, p.unit, p.category, p.active, p.merged_into, p.merged_at, p.barcode, p.cost_cents, p.price_cents, p.created_at,
          (select coalesce(sum(m.qty_change), 0) from stock_movements m where m.product_id = p.id)::float8 as stock,
          (select count(*) from stock_movements m where m.product_id = p.id)::int as moves
        from products p where p.name ilike '%embos%' or p.sku ilike '%embos%' or p.sku ilike 'TE1%' or p.sku ilike 'TE2%' or p.merged_into in (select id from products where name ilike '%embos%') order by p.id`;
      for (const p of ps) console.log("DIAG P", JSON.stringify(p));
      const ids = ps.map((p) => p.id as number);
      const merges = await pg`select id, target_id, created_target, source_ids, before, created_at, undone_at from product_merges order by id`;
      for (const m of merges) console.log("DIAG M", JSON.stringify(m));
      if (ids.length) {
        const mv = await pg`select id, product_id, location_id, type, qty_change::float8 as q, unit_cost_cents as c, reference, note, reason, source, created_at
          from stock_movements where product_id in ${pg(ids)} order by id`;
        for (const m of mv) console.log("DIAG V", JSON.stringify(m));
        const ch = await pg`select * from product_cost_history where product_id in ${pg(ids)} order by id`;
        for (const c of ch) console.log("DIAG C", JSON.stringify(c));
      }
      return `${ps.length} productos, ${merges.length} unificaciones registradas`;
}

async function main() {
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) { console.log("data tasks: no database, skipped"); return; }
  const done = new Set((await db.select({ name: dataTasks.name }).from(dataTasks)).map((r) => r.name));
  for (const t of TASKS) {
    if (done.has(t.name)) continue;
    const result = await t.run();
    await db.insert(dataTasks).values({ name: t.name, result });
    console.log(`data task ${t.name}: ${result}`);
  }
  await pg.end();
}

main().catch(async (e) => { console.error("data tasks failed:", e); await pg.end(); process.exit(1); });
