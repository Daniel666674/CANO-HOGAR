// The supplier's commercial invoice or packing list becomes the container's lines. Sofía reads the PDF (or photo),
// sends the lines here, and the code does the careful part: finds each product by reference, barcode or name,
// spots lines already loaded, checks the total, and leaves everything waiting for "¿Confirmo?".
import { readSheets, sheetsText } from "@/lib/sheet";
import { and, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { products, shipmentLines, shipments } from "@/db/schema";
import { addLine, getShipment, updateLine } from "@/lib/imports";
import { InventoryError } from "@/lib/inventory";
import { allowsDecimals, unitShort } from "@/lib/units";
import { getShipmentFile, listShipmentFiles, sniff } from "@/lib/shipment-files";
import { downloadMedia } from "@/lib/sofia/whatsapp";
import { ToolError, int, isAdmin, isWh, norm, obj, propose, str, type SofiaUser, type ToolDef } from "@/lib/sofia/toolkit";

const num = (description: string) => ({ type: "number", description });
const bool = (description: string) => ({ type: "boolean", description });
/** What Claude reads in one go without trouble (and what WhatsApp hands us quickly). */
const MAX_READ_BYTES = 3_000_000;
export const MAX_INVOICE_LINES = 200;
const SHOW_LINES = 12;

const usd = (n: number) => `US$ ${n.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qtyText = (q: number, unit: string) => `${q.toLocaleString("es-CO", { maximumFractionDigits: 3 })} ${unitShort(unit)}`;

type Prod = typeof products.$inferSelect;

/** The product an invoice line means: its id, then exact reference or barcode, then a name that only one product has. */
export async function matchProduct(line: { producto_id?: number; referencia?: string; descripcion?: string }): Promise<{ p: Prod | null; options: Prod[] }> {
  const id = Number(line.producto_id) || 0;
  if (id) {
    const [p] = await db.select().from(products).where(and(eq(products.id, id), eq(products.active, true)));
    if (p) return { p, options: [] };
  }
  const ref = String(line.referencia ?? "").trim();
  if (ref) {
    const [p] = await db.select().from(products).where(and(eq(products.active, true),
      or(sql`upper(${products.sku}) = ${ref.toUpperCase()}`, eq(products.barcode, ref.replace(/\s+/g, ""))))).limit(1);
    if (p) return { p, options: [] };
  }
  const words = norm(String(line.descripcion ?? "")).replace(/[^a-z0-9ñ ]+/g, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 5);
  if (!words.length) return { p: null, options: [] };
  const unaccent = sql`translate(lower(${products.name}), 'áéíóúüñ', 'aeiouun')`;
  const rows = await db.select().from(products).where(and(eq(products.active, true), ...words.map((w) => sql`${unaccent} like ${"%" + w + "%"}`))).limit(4);
  if (rows.length === 1) return { p: rows[0], options: [] };
  // Fewer words: candidates to ask about, never a guess.
  const loose = rows.length ? rows : await db.select().from(products).where(and(eq(products.active, true),
    or(...words.slice(0, 2).map((w) => sql`${unaccent} like ${"%" + w + "%"}`), ...(ref ? [ilike(products.sku, `%${ref}%`)] : [])))).limit(3);
  return { p: null, options: loose.slice(0, 3) };
}

export const INVOICE_TOOLS: ToolDef[] = [
  {
    name: "leer_archivo",
    description: "Vuelve a abrir un archivo para leerlo: uno de la lista «Archivos que te mandó» (archivo = su número) o uno guardado en un contenedor (contenedor_id + documento, ej. 'factura'). El contenido llega a continuación del resultado. Úsala cuando necesites leer un PDF, foto, Excel (.xlsx) o CSV que no está en este mensaje, por ejemplo la factura del proveedor o la lista de contenedores que vienen. Word no se puede leer.",
    schema: obj({
      archivo: int("Número en la lista «Archivos que te mandó»; 0 si es de un contenedor"),
      contenedor_id: int("Si el archivo está guardado en un contenedor; 0 si no"),
      documento: str("Del contenedor: palabra del documento o del nombre (ej. 'factura', 'lista de empaque'); vacío = el primero"),
    }, ["archivo"]),
    allowed: () => true,
    async run(i, ctx) {
      let data: Buffer, name: string;
      const n = Number(i.archivo) || 0;
      if (n) {
        const a = (ctx.attachments ?? [])[n - 1];
        if (!a) throw new ToolError(`No hay archivo número ${n}${ctx.attachments?.length ? `: la lista tiene ${ctx.attachments.length}` : ": no hay archivos recientes sin guardar"}.`);
        const got = await downloadMedia(a.mediaId, MAX_READ_BYTES);
        if (!got.ok) throw new ToolError(`No pude abrir el archivo (${got.why}).`);
        data = got.data; name = a.name ?? `archivo ${n}`;
      } else {
        if (!isWh(ctx.user)) throw new ToolError("Los documentos de importación no están disponibles para tu rol.");
        const sid = Number(i.contenedor_id) || 0;
        if (!sid) throw new ToolError("Dime el número del archivo o el contenedor.");
        const files = await listShipmentFiles(sid);
        const want = norm(String(i.documento ?? "").trim());
        const s = await getShipment(sid);
        if (!s) throw new ToolError("Ese contenedor no existe.");
        const label = new Map(s.docs.map((d) => [d.id, d.label]));
        const f = files.find((x) => !want || norm(`${label.get(x.docId ?? 0) ?? ""} ${x.name}`).includes(want));
        if (!f) throw new ToolError(files.length ? `No hay un archivo «${i.documento}» en ese contenedor. Hay: ${files.map((x) => x.name).join(", ")}.` : "Ese contenedor no tiene archivos guardados.");
        if (f.bytes > MAX_READ_BYTES) throw new ToolError(`«${f.name}» es muy pesado para leerlo (${Math.round(f.bytes / 1e6)} MB).`);
        const full = await getShipmentFile(f.id);
        data = Buffer.from(full!.data); name = f.name;
      }
      const type = sniff(data);
      if (type !== "application/pdf" && !type?.startsWith("image/")) {
        // Excel or CSV: read the cells as text.
        let sheets: ReturnType<typeof readSheets> = null;
        try { sheets = readSheets(data, name); } catch { sheets = null; }
        if (!sheets) throw new ToolError(`«${name}» no es PDF, foto, Excel (.xlsx) ni CSV: no lo puedo leer (sí lo puedo guardar y enviar). Si es un Excel viejo (.xls), pide que lo guarden como .xlsx.`);
        (ctx.reread ??= []).push({ mediaType: "text/plain", data: `Contenido de «${name}»:\n${sheetsText(sheets)}` });
        return { abierto: name, tipo: "hoja de cálculo", nota: "El contenido (filas y columnas) va a continuación de este resultado." };
      }
      (ctx.reread ??= []).push({ mediaType: type, data: data.toString("base64") });
      return { abierto: name, nota: "El contenido va a continuación de este resultado." };
    },
  },
  {
    name: "proponer_lineas_contenedor",
    description: "Prepara CARGAR al contenedor los productos de la factura comercial o la lista de empaque del proveedor (léela antes: si no está en este mensaje, usa leer_archivo). Pasa todas las líneas tal como vienen (referencia, descripción, cantidad en la unidad del producto, precio unitario en dólares); el sistema busca cada producto por referencia, código o nombre, actualiza los que ya estaban cargados y avisa cuáles no encontró. Con total_usd compara contra el total de la factura. crear_faltantes (solo administradores) crea como productos nuevos los que no existan. NO guarda hasta confirmar.",
    schema: obj({
      contenedor_id: int("De importaciones o documentos_contenedor"),
      lineas: {
        type: "array", description: `Las líneas de la factura (máximo ${MAX_INVOICE_LINES})`,
        items: obj({
          referencia: str("Referencia o código del proveedor; vacío si no tiene"),
          descripcion: str("Descripción tal como viene"),
          cantidad: num("Cantidad en unidades del producto (si dice 20 cajas de 12, son 240)"),
          precio_usd: num("Precio unitario en dólares; 0 si no viene"),
          producto_id: int("Si ya sabes cuál es (buscar_productos); 0 si no"),
        }, ["descripcion", "cantidad"]),
      },
      total_usd: num("Total de la factura en dólares para comparar; 0 si no aplica"),
      crear_faltantes: bool("Crear como productos nuevos los que no existan (solo administradores)"),
    }, ["contenedor_id", "lineas"]),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no maneja importaciones.");
      const s = await getShipment(Number(i.contenedor_id) || 0);
      if (!s || s.status === "cancelled") throw new ToolError("Ese contenedor no existe.");
      if (s.status === "received") throw new ToolError(`El contenedor ${s.container} ya se recibió en bodega: sus productos ya no se cambian.`);
      const raw = Array.isArray(i.lineas) ? (i.lineas as Record<string, unknown>[]) : [];
      if (!raw.length) throw new ToolError("No hay líneas: lee la factura y pásalas todas.");
      if (raw.length > MAX_INVOICE_LINES) throw new ToolError(`Son ${raw.length} líneas; el máximo por vez es ${MAX_INVOICE_LINES}. Pásalas en dos partes.`);
      const fin = isAdmin(ctx.user);
      const create = !!i.crear_faltantes && fin;
      const existing = new Map(s.lines.map((l) => [l.productId, l]));

      type Item = { productId: number; sku: string; name: string; unit: string; qty: number; usd: number | null; lineId: number | null; was: number | null };
      const items: Item[] = [];
      const news: { sku: string; name: string; qty: number; usd: number | null }[] = [];
      const missing: { linea: number; referencia: string; descripcion: string; opciones: { producto_id: number; sku: string; nombre: string }[] }[] = [];
      const problems: string[] = [];
      for (const [k, x] of raw.entries()) {
        const qty = Math.round(Number(x.cantidad) * 1000) / 1000;
        const desc = String(x.descripcion ?? "").trim().slice(0, 120);
        const ref = String(x.referencia ?? "").trim().slice(0, 40);
        const price = Number(x.precio_usd) > 0 ? Math.round(Number(x.precio_usd) * 10000) / 10000 : null;
        if (!(qty > 0)) { problems.push(`línea ${k + 1} (${desc || ref}): cantidad inválida`); continue; }
        const { p, options } = await matchProduct({ producto_id: Number(x.producto_id) || 0, referencia: ref, descripcion: desc });
        if (!p) {
          if (create && ref && desc) {
            if (news.some((n) => n.sku === ref.toUpperCase())) { problems.push(`línea ${k + 1}: la referencia ${ref} se repite`); continue; }
            news.push({ sku: ref.toUpperCase(), name: desc, qty, usd: price });
          } else missing.push({ linea: k + 1, referencia: ref, descripcion: desc, opciones: options.map((o) => ({ producto_id: o.id, sku: o.sku, nombre: o.name })) });
          continue;
        }
        if (!allowsDecimals(p.unit) && !Number.isInteger(qty)) { problems.push(`línea ${k + 1}: «${p.name}» va por ${unitShort(p.unit)}, la cantidad debe ser entera`); continue; }
        const dup = items.find((it) => it.productId === p.id);
        if (dup) { dup.qty = Math.round((dup.qty + qty) * 1000) / 1000; if (price != null) dup.usd = price; continue; } // the same product twice on the invoice
        const old = existing.get(p.id);
        items.push({ productId: p.id, sku: p.sku, name: p.name, unit: p.unit, qty, usd: fin ? price : null, lineId: old?.id ?? null, was: old ? Number(old.qtyExpected) : null });
      }
      if (!items.length && !news.length) {
        return { error: "No encontré ningún producto de la factura en el catálogo.", sin_producto: missing.slice(0, 30), problemas: problems,
          instruccion: fin ? "Pregunta si los crea como productos nuevos (crear_faltantes=true) o cuáles son (producto_id)." : "Pregunta cuáles son (producto_id) o pide a un administrador que los cree." };
      }
      const total = [...items, ...news].reduce((t, it) => t + (it.usd ?? 0) * it.qty, 0);
      const totalAsked = Number(i.total_usd) > 0 ? Number(i.total_usd) : null;
      const off = fin && totalAsked && total > 0 && Math.abs(total - totalAsked) > Math.max(1, totalAsked * 0.005);

      const lines = items.map((it) => `• ${qtyText(it.qty, it.unit)} · ${it.sku} ${it.name}${it.usd != null ? ` · ${usd(it.usd)}` : ""}${it.was != null ? ` (ya estaba: ${qtyText(it.was, it.unit)})` : ""}`);
      const parts = [
        `Cargar al contenedor ${s.container} ${items.length + news.length} producto${items.length + news.length === 1 ? "" : "s"}${fin && total > 0 ? ` por ${usd(total)}` : ""}:`,
        ...lines.slice(0, SHOW_LINES),
        ...(lines.length > SHOW_LINES ? [`• … y ${lines.length - SHOW_LINES} más`] : []),
        ...(news.length ? [`Productos nuevos que se crean (${news.length}): ${news.slice(0, 8).map((n) => `${n.sku} ${n.name}`).join("; ")}${news.length > 8 ? "…" : ""}`] : []),
        ...(missing.length ? [`⚠️ No se cargan (no encontré el producto): ${missing.slice(0, 6).map((m) => m.referencia || m.descripcion).join("; ")}${missing.length > 6 ? ` y ${missing.length - 6} más` : ""}`] : []),
        ...(problems.length ? [`⚠️ ${problems.slice(0, 4).join("; ")}`] : []),
        ...(off ? [`⚠️ La suma da ${usd(total)} y la factura dice ${usd(totalAsked!)}: revisa antes de confirmar.`] : []),
      ];
      const r = await propose(ctx, "lineas_contenedor", {
        shipmentId: s.id,
        items: items.map(({ productId, qty, usd: u, lineId }) => ({ productId, qty, usd: u, lineId })),
        news: news.map((n) => ({ ...n, usd: fin ? n.usd : null })),
      }, parts.join("\n"));
      return { ...r, ...(missing.length ? { sin_producto: missing.slice(0, 30) } : {}), ...(problems.length ? { problemas: problems } : {}) };
    },
  },
];

export const INVOICE_EXEC: Record<string, (d: Record<string, unknown>, u: SofiaUser, summary: string) => Promise<string>> = {
  async lineas_contenedor(d, u) {
    if (!isWh(u)) throw new ToolError("Tu rol no maneja importaciones.");
    const shipmentId = Number(d.shipmentId);
    const [s] = await db.select({ status: shipments.status, container: shipments.container }).from(shipments).where(eq(shipments.id, shipmentId));
    if (!s || s.status === "received" || s.status === "cancelled") throw new ToolError("ese contenedor ya está cerrado.");
    const fin = isAdmin(u);
    type It = { productId: number; qty: number; usd: number | null; lineId: number | null };
    let added = 0, updated = 0, created = 0;
    const bad: string[] = [];
    const run = async (what: string, f: () => Promise<unknown>) => {
      try { await f(); return true; } catch (e) {
        if (e instanceof InventoryError) { bad.push(`${what}: ${e.message}`); return false; }
        throw e;
      }
    };
    for (const it of (d.items as It[]) ?? []) {
      // The line may have been added or removed in the app since: look again.
      const [cur] = await db.select({ id: shipmentLines.id }).from(shipmentLines)
        .where(and(eq(shipmentLines.shipmentId, shipmentId), eq(shipmentLines.productId, it.productId))).limit(1);
      if (cur) { if (await run(`producto ${it.productId}`, () => updateLine(cur.id, { qtyExpected: it.qty, ...(fin && it.usd != null ? { unitPriceUsd: it.usd } : {}) }))) updated++; }
      else if (await run(`producto ${it.productId}`, () => addLine(shipmentId, it.productId, it.qty, null, fin ? it.usd : null))) added++;
    }
    for (const n of (d.news as { sku: string; name: string; qty: number; usd: number | null }[]) ?? []) {
      if (!fin) break;
      const ok = await run(n.sku, async () => {
        const [p] = await db.insert(products).values({ sku: n.sku, name: n.name, unit: "und", priceCents: 0, costCents: 0, reorderPoint: 0 })
          .onConflictDoNothing().returning({ id: products.id });
        if (!p) throw new InventoryError("ya existe esa referencia");
        await addLine(shipmentId, p.id, n.qty, null, n.usd);
      });
      if (ok) created++;
    }
    if (!added && !updated && !created) throw new ToolError(`no pude cargar nada:\n${bad.join("\n")}`);
    const done = [added && `${added} producto${added === 1 ? "" : "s"} nuevo${added === 1 ? "" : "s"} en el contenedor`, updated && `${updated} actualizado${updated === 1 ? "" : "s"}`,
      created && `${created} creado${created === 1 ? "" : "s"} en el catálogo (sin precio ni costo: complétalos en Productos)`].filter(Boolean).join(", ");
    return `Listo ✅ Contenedor ${s.container}: ${done}.${bad.length ? `\n\nNo pude con:\n${bad.slice(0, 8).map((b) => `• ${b}`).join("\n")}` : ""}\nRevísalo en la app, pestaña Productos del contenedor.`;
  },
};
