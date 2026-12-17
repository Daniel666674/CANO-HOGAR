// The list of incoming containers: an Excel (built here byte by byte) or what Sofía read from a PDF becomes many
// containers with their products in one confirmation. Unknown products are asked first, containers that already
// exist are not repeated, a newer list updates dates and BL, stock on its way shows up, and the owner hears of
// arrivals in the morning. Runs against the local database (each run tags its data).
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { assistantPending, locations, products, shipmentDocs, shipmentLines, shipments, suppliers, users } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";
import { readSheets, readXlsx, sheetsText } from "../src/lib/sheet";
import { applyUpdates, containerKey, createBatch, importNews, incoming, itemsFromSheet, planBatch, planUpdates, toDate, toNumber } from "../src/lib/shipment-batch";
import { matchProduct } from "../src/lib/sofia/invoice";
import { executePending, runTool, toolsFor, type SofiaUser, type ToolCtx } from "../src/lib/sofia/tools";
import { todayISO } from "../src/lib/format";

/* A tiny .xlsx writer: zip (deflate) of the XML parts. */
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8"), data = deflateRawSync(raw), nm = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, nm, data); central.push(c, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, e]);
}
const serial = (iso: string) => (Date.parse(iso + "T00:00:00Z") - Date.UTC(1899, 11, 30)) / 864e5;
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** Strings go inline or shared (both happen in real files); numbers styled 1 are dates. */
function xlsx(rows: (string | number | { d: string })[][]) {
  const shared: string[] = [];
  const colL = (i: number) => String.fromCharCode(65 + i);
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = `${colL(ci)}${ri + 1}`;
    if (v === "") return "";
    if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
    if (typeof v === "object") return `<c r="${ref}" s="1"><v>${serial(v.d)}</v></c>`;
    if (ci % 2) return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
    shared.push(v); return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
  }).join("")}</row>`).join("");
  return zip({
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="Notas" sheetId="1" r:id="rId2"/><sheet name="Contenedores" sheetId="2" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="ws" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `<sst>${shared.map((s) => `<si><r><t>${esc(s)}</t></r></si>`).join("")}</sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${body}</sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Solo notas</t></is></c></row></sheetData></worksheet>`,
  });
}

async function main() {
  /* ── Small readers ── */
  assert.equal(toDate("12/01/2027"), "2027-01-12");
  assert.equal(toDate("5-feb-27"), "2027-02-05");
  assert.equal(toDate("2027-03-09"), "2027-03-09");
  assert.equal(toDate(String(serial("2027-04-30"))), "2027-04-30");
  assert.equal(toDate("31/02/2027"), null);
  assert.equal(toDate("pronto"), null);
  assert.equal(toNumber("US$ 2.35"), 2.35);
  assert.equal(toNumber("1.500"), 1500);
  assert.equal(toNumber("1,234.50"), 1234.5);
  assert.equal(containerKey("MSKU 220781-4"), "MSKU2207814");
  const csv = readSheets(Buffer.from("contenedor;eta\nABCU1;12/01/2027\n"), "lista.csv");
  assert.deepEqual(csv?.[0].rows[1], ["ABCU1", "12/01/2027"]);
  assert.equal(readSheets(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])), null, "old .xls is refused");
  console.log("readers OK");

  const tag = Date.now().toString().slice(-7);
  const today = todayISO();
  const C1 = `TSTU${tag}1`, C2 = `TSTU${tag}2`, C3 = `TSTU${tag}3`;
  const [loc] = await db.insert(locations).values({ name: "LOTE" + tag }).returning();
  const [owner] = await db.insert(users).values({ name: "Juan lote " + tag, username: "lt" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [seller] = await db.insert(users).values({ name: "Laura lote " + tag, username: "lv" + tag, role: "vendedor", passwordHash: hashPassword("x12345678") }).returning();
  const [sup] = await db.insert(suppliers).values({ name: `Ningbo Textiles ${tag} Co` }).returning();
  const [polar] = await db.insert(products).values({ sku: `PL${tag}`, name: `Tela polar lote ${tag}`, unit: "m", costCents: 900_000, priceCents: 1_500_000 }).returning();
  const [cobija] = await db.insert(products).values({ sku: `CB${tag}`, name: `Cobija lote ${tag}`, unit: "und", costCents: 2_000_000, priceCents: 4_000_000 }).returning();

  /* ── The Excel ── */
  const book = xlsx([
    ["LISTA DE CONTENEDORES — DICIEMBRE"],
    [],
    ["Container No.", "B/L", "Supplier", "ETA", "Ref", "Description", "Qty", "Unit price USD"],
    [C1, `BL${tag}1`, `Ningbo Textiles ${tag} Co`, { d: addDays(today, 20) }, `PL${tag}`, "Polar fleece", 1200.5, 1.85],
    ["", "", "", "", `CB${tag}`, "Blanket 180x220", 300, 6.4],
    [C2, `BL${tag}2`, `Nuevo Proveedor ${tag}`, { d: addDays(today, 3) }, `ZZ${tag}`, `Toalla rara ${tag}`, 500, 2],
    [C2, "", "", "", `CB${tag}`, "Blanket 180x220", 100, 6.4],
    ["", "", "", "", "", "TOTAL", 2100.5, ""],
  ]);
  const sheets = readXlsx(book);
  assert.deepEqual(sheets.map((s) => s.name), ["Notas", "Contenedores"]);
  const rows = sheets[1].rows;
  assert.equal(rows[3][3], addDays(today, 20), "styled numbers become dates");
  assert.equal(rows[3][6], "1200.5");
  assert.match(sheetsText(sheets), /fila 4: TSTU\d+1 \| BL/);
  const map = { contenedor: "Container No.", bl: "B/L", proveedor: "supplier", eta: "ETA", referencia: "Ref", descripcion: "Description", cantidad: "Qty", precio_usd: "H" };
  const r = itemsFromSheet(rows, map);
  assert.equal(r.header, 3, "finds the header row by itself");
  assert.deepEqual(r.unknown, []);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].lines.length, 2, "an empty container cell belongs to the container above");
  assert.equal(r.items[1].lines.length, 2, "a repeated container adds its lines");
  assert.equal(r.items[1].eta, addDays(today, 3));
  assert.ok(!r.items.some((i) => i.lines.some((l) => /total/i.test(l.desc))), "the total row is not a product");
  assert.deepEqual(itemsFromSheet(rows, { contenedor: "Contenedor X" }).unknown, ["contenedor («Contenedor X»)"]);
  console.log("excel OK");

  /* ── Plan: an unknown product is asked, not guessed ── */
  const p1 = await planBatch(r.items, [], matchProduct);
  assert.equal(p1.missing.length, 1);
  assert.equal(p1.missing[0].descripcion, `Toalla rara ${tag}`);
  assert.deepEqual(p1.missing[0].contenedores, [C2]);
  const p2 = await planBatch(r.items, [{ key: p1.missing[0].key, create: { name: `Toalla jacquard ${tag}`, unit: "und" } }], matchProduct);
  assert.equal(p2.missing.length, 0);
  assert.equal(p2.plan.items.length, 2);
  assert.equal(p2.plan.items[0].supplierId, sup.id, "supplier found by name");
  assert.deepEqual(p2.plan.newSuppliers, [`Nuevo Proveedor ${tag}`]);
  assert.equal(p2.plan.newProducts[0].sku, `ZZ${tag}`);
  assert.deepEqual(p2.problems, []);

  /* ── Create both at once ── */
  const made = await createBatch(p2.plan, loc.id, owner.id);
  assert.deepEqual(made.map((m) => m.container), [C1, C2]);
  const ships = await db.select().from(shipments).where(inArray(shipments.id, made.map((m) => m.id))).orderBy(shipments.id);
  assert.equal(ships[0].locationId, loc.id);
  assert.equal(ships[0].blNumber, `BL${tag}1`);
  assert.equal(ships[0].eta, addDays(today, 20));
  assert.equal(ships[0].status, "transit");
  assert.equal(ships[0].fxAuto, true, "follows the official TRM");
  const lines1 = await db.select().from(shipmentLines).where(eq(shipmentLines.shipmentId, ships[0].id));
  assert.equal(lines1.find((l) => l.productId === polar.id)?.qtyExpected, 1200.5);
  assert.equal(lines1.find((l) => l.productId === polar.id)?.unitPriceUsd, 1.85);
  assert.equal(lines1.find((l) => l.productId === polar.id)?.unitCostCents, 900_000);
  const [newSup] = await db.select().from(suppliers).where(eq(suppliers.name, `Nuevo Proveedor ${tag}`));
  assert.equal(ships[1].supplierId, newSup.id);
  const [toalla] = await db.select().from(products).where(eq(products.sku, `ZZ${tag}`));
  assert.equal(toalla.name, `Toalla jacquard ${tag}`);
  assert.equal((await db.select().from(shipmentDocs).where(eq(shipmentDocs.shipmentId, ships[1].id))).length, 3, "the three basic documents");
  console.log("create OK");

  /* ── Again: nothing is repeated ── */
  const again = await planBatch(r.items, [], matchProduct);
  assert.equal(again.plan.items.length, 0);
  assert.deepEqual(again.existing.map((e) => e.container).sort(), [C1, C2]);
  await assert.rejects(createBatch(p2.plan, loc.id, owner.id), /ya existe/i);
  await assert.rejects(createBatch({ ...p2.plan, newProducts: [], newSuppliers: [], items: p2.plan.items.map((i) => ({ ...i, lines: [] })) }, loc.id, owner.id), /contenedor .* ya existe/);
  assert.equal((await db.select().from(shipments).where(eq(shipments.container, C1))).length, 1, "all or nothing");

  /* ── Stock on its way and the morning news ── */
  const way = await incoming([cobija.id]);
  assert.equal(way.get(cobija.id)?.reduce((s, x) => s + x.qty, 0), 400);
  assert.equal(way.get(cobija.id)?.[0].container, C2, "soonest first");
  const news = await importNews(today);
  assert.ok(news.includes(`🚢 ${C2} llega en 3 días (${addDays(today, 3)})`), news.join("\n"));
  assert.ok(news.some((l) => l.startsWith(`📄 ${C2}: faltan BL, lista de empaque, factura`)), "arriving soon without documents");
  assert.ok(!news.some((l) => l.includes(C1)), "20 days away: nothing yet");
  console.log("news OK");

  /* ── A newer list updates what changed ── */
  const [blank] = await db.insert(shipments).values({ container: `POR ASIGNAR ${tag}`, blNumber: `BL${tag}3`, locationId: loc.id, status: "transit" }).returning();
  const upd = await planUpdates([
    { ...r.items[0], eta: addDays(today, 25), bl: `BL${tag}1`, lines: [] },
    { ...r.items[1], eta: null, arrivedOn: today, nationalized: true, lines: [] },
    { container: C3, bl: `BL${tag}3`, supplier: null, origin: "China", port: null, orderedOn: null, etd: null, eta: null, arrivedOn: null, nationalized: null, incoterm: null, notes: null, lines: [] },
    { container: `NOPE${tag}`, bl: null, supplier: null, origin: null, port: null, orderedOn: null, etd: null, eta: null, arrivedOn: null, nationalized: null, incoterm: null, notes: null, lines: [] },
  ]);
  assert.deepEqual(upd.notFound, [`NOPE${tag}`]);
  assert.equal(upd.changes.length, 3);
  assert.deepEqual(upd.changes[0].lines, [`Llegada estimada (ETA): ${addDays(today, 20)} → ${addDays(today, 25)}`]);
  assert.ok(upd.changes[1].lines.includes(`Llegó a puerto: ${today}`) && upd.changes[1].lines.includes("Nacionalizado: no → sí"));
  assert.ok(upd.changes[2].lines.includes(`Número: POR ASIGNAR ${tag} → ${C3}`), "the real number replaces POR ASIGNAR");
  const ap = await applyUpdates(upd.changes);
  assert.deepEqual(ap, { ok: 3, bad: [] });
  const [s1] = await db.select().from(shipments).where(eq(shipments.id, ships[0].id));
  assert.equal(s1.eta, addDays(today, 25));
  const [s2] = await db.select().from(shipments).where(eq(shipments.id, ships[1].id));
  assert.equal(s2.status, "port"); assert.equal(s2.arrivedOn, today); assert.equal(s2.nationalized, true);
  const [s3] = await db.select().from(shipments).where(eq(shipments.id, blank.id));
  assert.equal(s3.container, C3); assert.equal(s3.origin, "China");
  assert.equal((await planUpdates([{ ...r.items[0], eta: addDays(today, 25), lines: [] }])).changes.length, 0, "same data: no changes");
  console.log("update OK");

  /* ── Sofía: from a PDF list, asking the warehouse and the unknown product first ── */
  const ownerU: SofiaUser = { id: owner.id, name: owner.name, role: "admin", locationId: null };
  const sellerU: SofiaUser = { id: seller.id, name: seller.name, role: "vendedor", locationId: null };
  const names = (u: SofiaUser) => toolsFor(u).map((t) => t.name);
  assert.ok(names(ownerU).includes("proponer_contenedores_lote") && names(ownerU).includes("proponer_actualizar_contenedores"));
  assert.ok(!names(sellerU).includes("proponer_contenedores_lote"), "only the owner creates containers");
  const conv = "lote" + tag;
  const ctx: ToolCtx = { user: ownerU, conv, runId: crypto.randomUUID(), dryRun: false, outbox: [] };
  const D1 = `PDFU${tag}1`, D2 = `PDFU${tag}2`;
  const first = await runTool("proponer_contenedores_lote", {
    contenedores: [
      { contenedor: D1, bl: `PB${tag}1`, proveedor: `ningbo textiles ${tag} co`, eta: "15/01/2027", lineas: [{ referencia: `PL${tag}`, descripcion: "Polar", cantidad: 800, precio_usd: 1.9 }] },
      { contenedor: D2, proveedor: `Ningbo Textiles ${tag} Co`, eta: "2027-01-20", lineas: [{ referencia: "", descripcion: `Sabana misteriosa ${tag}`, cantidad: 50, precio_usd: 4 }] },
    ],
  }, ctx);
  assert.equal(first.ok, true, JSON.stringify(first.result));
  const f = first.result as { falta_bodega?: boolean; faltan_productos?: { clave: string }[]; bodegas?: { bodega_id: number }[] };
  assert.equal(f.falta_bodega, true, "always asks the warehouse");
  assert.ok(f.bodegas?.some((b) => b.bodega_id === loc.id));
  assert.equal(f.faltan_productos?.length, 1);
  // Part two of a long list, then the answers — without repeating the list.
  const part2 = await runTool("proponer_contenedores_lote", { agregar: true, contenedores: [{ contenedor: `${D1.slice(0, 4)} ${D1.slice(4)}`, lineas: [{ referencia: `CB${tag}`, descripcion: "Cobija", cantidad: 20 }] }] }, ctx);
  assert.equal(part2.ok, true, JSON.stringify(part2.result));
  assert.equal((part2.result as { contenedores_leidos: number }).contenedores_leidos, 2, "the same container in two parts is one");
  const ready = await runTool("proponer_contenedores_lote", { bodega_id: loc.id, decisiones: [{ clave: f.faltan_productos![0].clave, producto_id: polar.id }] }, ctx);
  assert.equal(ready.ok, true);
  assert.match((ready.result as { resumen: string }).resumen, /Crear 2 contenedores con destino a LOTE/);
  const [pend] = await db.select().from(assistantPending).where(and(eq(assistantPending.conv, conv), eq(assistantPending.status, "pending"))).orderBy(desc(assistantPending.id)).limit(1);
  assert.match(pend.summary, new RegExp(`${D1} · Ningbo Textiles ${tag} Co · ETA`));
  assert.equal((await db.select().from(shipments).where(eq(shipments.container, D1))).length, 0, "nothing saved before «sí»");
  const ex = await executePending(pend, ownerU, true, true);
  assert.equal(ex.ok, true, ex.text);
  assert.match(ex.text, /Creé 2 contenedores/);
  const [d1] = await db.select().from(shipments).where(eq(shipments.container, D1));
  const dl = await db.select().from(shipmentLines).where(eq(shipmentLines.shipmentId, d1.id));
  assert.equal(dl.length, 2, "lines from both parts");
  const [d2] = await db.select().from(shipments).where(eq(shipments.container, D2));
  const [d2l] = await db.select().from(shipmentLines).where(eq(shipmentLines.shipmentId, d2.id));
  assert.equal(d2l.productId, polar.id, "the owner's answer: use the existing product");
  const drafts = await db.select().from(assistantPending).where(and(eq(assistantPending.conv, conv), eq(assistantPending.status, "draft")));
  assert.equal(drafts.length, 0, "the draft is closed");

  // The update tool, and product search showing what is on its way.
  const up = await runTool("proponer_actualizar_contenedores", { contenedores: [{ contenedor: D2, eta: "2027-01-28" }] }, { ...ctx, runId: crypto.randomUUID() });
  assert.equal(up.ok, true, JSON.stringify(up.result));
  assert.match((up.result as { resumen: string }).resumen, /2027-01-20 → 2027-01-28/);
  const look = await runTool("buscar_productos", { texto: `PL${tag}` }, ctx);
  const res = (look.result as { resultados: { en_camino?: { contenedor: string }[] }[] }).resultados[0];
  assert.ok(res.en_camino?.some((c) => c.contenedor === D1), JSON.stringify(res));
  console.log("sofia OK");
  console.log("shipment-batch OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
