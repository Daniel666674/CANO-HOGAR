// Sofía and the list of incoming containers: she reads it (Excel, CSV, PDF, photo or text), asks about products she
// does not know and the destination warehouse, and creates all the containers at once when the owner says yes.
// A newer version of the list updates dates, BL and status of the ones already created.
import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { assistantPending } from "@/db/schema";
import { listLocations } from "@/lib/inventory";
import { readSheets, type Sheet } from "@/lib/sheet";
import {
  FIELDS, MAX_CONTAINERS, MAX_LINES, applyUpdates, createBatch, itemsFromInput, itemsFromSheet, mergeItems, planBatch, planUpdates,
  type BatchItem, type Change, type Decision, type Mapping, type Plan,
} from "@/lib/shipment-batch";
import { normalizeUnit, unitShort } from "@/lib/units";
import { shortDay } from "@/lib/format";
import { matchProduct } from "@/lib/sofia/invoice";
import { downloadMedia } from "@/lib/sofia/whatsapp";
import { ToolError, int, isAdmin, obj, propose, str, type SofiaUser, type ToolCtx, type ToolDef } from "@/lib/sofia/toolkit";

const bool = (description: string) => ({ type: "boolean", description });
const MAX_FILE = 8_000_000;
const DRAFT = "contenedores_borrador";

const usd = (n: number) => `US$ ${n.toLocaleString("es-CO", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const day = (d: string | null) => (d ? shortDay(d) : "sin fecha");

const COLUMNS = obj(Object.fromEntries(FIELDS.map((f) => [f, str(f === "cantidad" ? "Encabezado de la cantidad (en la unidad del producto)" : f === "precio_usd" ? "Encabezado del precio unitario en dólares" : f === "llegada" ? "Fecha en que llegó a puerto" : `Encabezado de ${f.replace("_", " ")}`)])), []);
const CONTAINER = obj({
  contenedor: str("Número del contenedor (ej. MSKU2207814); vacío si aún no lo tiene"), bl: str(""), proveedor: str(""), origen: str("País o ciudad"), puerto: str("Puerto de llegada"),
  fecha_pedido: str("AAAA-MM-DD"), etd: str("Zarpe AAAA-MM-DD"), eta: str("Llegada estimada AAAA-MM-DD"), llegada: str("Si ya llegó a puerto: AAAA-MM-DD"), nacionalizado: bool(""),
  incoterm: str("FOB, CIF, EXW…"), notas: str(""),
  lineas: { type: "array", items: obj({ referencia: str(""), descripcion: str(""), cantidad: { type: "number", description: "En la unidad del producto" }, precio_usd: { type: "number", description: "Unitario; 0 si no viene" }, producto_id: int("0 si no lo sabes") }, ["descripcion", "cantidad"]) },
}, ["contenedor"]);

/* ── The draft: what was read, kept between messages (the owner answers questions before confirming) ── */

interface Draft { items: BatchItem[]; decisions: Decision[]; source: string }

async function loadDraft(ctx: ToolCtx): Promise<Draft | null> {
  const [row] = await db.select().from(assistantPending)
    .where(and(eq(assistantPending.conv, ctx.conv), eq(assistantPending.kind, DRAFT), eq(assistantPending.status, "draft"), gte(assistantPending.createdAt, new Date(Date.now() - 6 * 3600e3))))
    .orderBy(desc(assistantPending.id)).limit(1);
  return (row?.payload as Draft | undefined) ?? null;
}
async function saveDraft(ctx: ToolCtx, d: Draft) {
  await db.update(assistantPending).set({ status: "expired", decidedAt: new Date() })
    .where(and(eq(assistantPending.conv, ctx.conv), eq(assistantPending.kind, DRAFT), eq(assistantPending.status, "draft")));
  await db.insert(assistantPending).values({ conv: ctx.conv, userId: ctx.user.id, runId: ctx.runId, kind: DRAFT, payload: d, summary: `Borrador: ${d.items.length} contenedores`, status: "draft", dryRun: ctx.dryRun });
}
async function dropDraft(userId: number) {
  await db.update(assistantPending).set({ status: "done", decidedAt: new Date() })
    .where(and(eq(assistantPending.userId, userId), eq(assistantPending.kind, DRAFT), eq(assistantPending.status, "draft")));
}

/** The containers in this call: from an Excel/CSV with the chosen columns, or the list Sofía read from a PDF, photo or text. */
async function readInput(i: Record<string, unknown>, ctx: ToolCtx): Promise<{ items: BatchItem[]; source: string } | null> {
  const n = Number(i.archivo) || 0;
  if (n) {
    const a = (ctx.attachments ?? [])[n - 1];
    if (!a) throw new ToolError(`No hay archivo número ${n}${ctx.attachments?.length ? `: la lista tiene ${ctx.attachments.length}` : ": pídele que lo mande de nuevo"}.`);
    const got = await downloadMedia(a.mediaId, MAX_FILE);
    if (!got.ok) throw new ToolError(`No pude abrir el archivo (${got.why}).`);
    let sheets: Sheet[] | null = null;
    try { sheets = readSheets(got.data, a.name ?? ""); } catch { sheets = null; }
    if (!sheets) throw new ToolError("Ese archivo no es un Excel (.xlsx) ni CSV. Si es PDF o foto, léelo y pasa los contenedores en «contenedores».");
    const want = String(i.hoja ?? "").trim().toLowerCase();
    const sheet = (want && sheets.find((s) => s.name.toLowerCase().includes(want))) || [...sheets].sort((x, y) => y.rows.length - x.rows.length)[0];
    if (!sheet) throw new ToolError("El Excel no tiene hojas con datos.");
    const map = (i.columnas ?? {}) as Mapping;
    if (!map.contenedor && !map.bl) throw new ToolError("Dime en «columnas» qué encabezado tiene el número del contenedor (o el BL). Lee el archivo con leer_archivo si no lo has visto.");
    const r = itemsFromSheet(sheet.rows, map, Number(i.fila_encabezado) || 0);
    if (r.unknown.length) throw new ToolError(`En la hoja «${sheet.name}» no encontré estas columnas: ${r.unknown.join(", ")}. Usa el texto exacto del encabezado o la letra de la columna.`);
    if (!r.items.length) throw new ToolError(`No encontré contenedores en la hoja «${sheet.name}» (encabezado en la fila ${r.header}). Revisa las columnas.`);
    return { items: r.items, source: `${a.name ?? "Excel"} · hoja ${sheet.name}` };
  }
  if (Array.isArray(i.contenedores) && i.contenedores.length) return { items: itemsFromInput(i.contenedores as Record<string, unknown>[]), source: "lista" };
  return null;
}

function decisionsFrom(raw: unknown): Decision[] {
  if (!Array.isArray(raw)) return [];
  const key = (x: Record<string, unknown>) => {
    const n = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    return n(x.clave) || n(x.referencia) || n(x.descripcion);
  };
  return (raw as Record<string, unknown>[]).map((x): Decision => ({
    key: key(x), productId: Number(x.producto_id) || null,
    create: x.crear ? { name: String(x.nombre || x.descripcion || "").trim().slice(0, 120), unit: normalizeUnit(String(x.unidad ?? "")) ?? "und", sku: String(x.sku ?? x.referencia ?? "").trim() || null } : null,
  })).filter((d) => d.key && (d.productId || d.create?.name));
}

function summaryOf(plan: Plan, loc: string, skipped: { container: string }[], problems: string[]) {
  const rows = plan.items.map((it) => {
    const total = it.lines.reduce((s, l) => s + (l.usd ?? 0) * l.qty, 0);
    return `• ${it.container || `BL ${it.bl}` || "sin número"} · ${it.supplierName ?? "sin proveedor"} · ETA ${day(it.eta)} · ${it.lines.length} producto${it.lines.length === 1 ? "" : "s"}${total ? ` · ${usd(total)}` : ""}`;
  });
  const parts = [`Crear ${plan.items.length} contenedor${plan.items.length === 1 ? "" : "es"} con destino a ${loc}:`, ...rows];
  if (plan.newSuppliers.length) parts.push(`Proveedores nuevos: ${plan.newSuppliers.join(", ")}`);
  if (plan.newProducts.length) parts.push(`Productos nuevos (sin precio ni costo, se completan en Productos): ${plan.newProducts.map((p) => `${p.name} (${unitShort(p.unit)})`).join(", ")}`);
  if (skipped.length) parts.push(`Ya existían, no se crean: ${skipped.map((s) => s.container).join(", ")}`);
  if (problems.length) parts.push(`Se omiten: ${problems.slice(0, 6).join("; ")}${problems.length > 6 ? ` y ${problems.length - 6} más` : ""}`);
  return parts.join("\n");
}

export const SHIPMENT_TOOLS: ToolDef[] = [
  {
    name: "proponer_contenedores_lote",
    description: "Prepara CREAR muchos contenedores de importación a la vez (la lista de contenedores que vienen), cada uno con sus productos. "
      + "Fuente: un Excel o CSV de «Archivos que te mandó» (archivo + columnas: el texto del encabezado o la letra de cada columna; el sistema lee TODAS las filas, no las copies) "
      + "o, si viene en PDF, foto o texto, la lista en «contenedores». Si la lista es muy larga, mándala en partes con agregar=true. "
      + "Lo leído queda guardado en un borrador: para responder preguntas llama de nuevo solo con lo nuevo (bodega_id y/o decisiones), sin repetir los contenedores. "
      + "Devuelve los productos que no encontró (pregúntale al dueño qué hacer con cada uno), los contenedores que ya existían y la bodega si falta. Solo administradores. NO guarda hasta confirmar.",
    schema: obj({
      bodega_id: int("Bodega de destino (listar_bodegas). Pregúntala SIEMPRE antes; 0 si aún no la sabes"),
      archivo: int("Número del Excel/CSV en «Archivos que te mandó»; 0 si no"),
      hoja: str("Nombre de la hoja del Excel; vacío = la que tiene más filas"),
      fila_encabezado: int("Fila de los encabezados; 0 = la busca sola"),
      columnas: COLUMNS,
      contenedores: { type: "array", description: `Si los datos vienen de PDF, foto o texto: un elemento por contenedor (máximo ${MAX_CONTAINERS})`, items: CONTAINER },
      agregar: bool("true = sumar estos contenedores al borrador anterior (lista larga en partes)"),
      decisiones: {
        type: "array", description: "Lo que el dueño decidió sobre productos que no encontré",
        items: obj({
          clave: str("La «clave» del faltante"), producto_id: int("Usar este producto existente; 0 si se crea"),
          crear: bool("true = crear producto nuevo"), nombre: str("Nombre del producto nuevo"), unidad: str("m, kg, m2, rollo, und o paq"), sku: str("Referencia; vacío = la del archivo"),
        }, ["clave"]),
      },
    }, []),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores crean contenedores.");
      const input = await readInput(i, ctx);
      const prev = await loadDraft(ctx);
      if (!input && !prev) throw new ToolError("No hay lista de contenedores: pasa el archivo (archivo + columnas) o los contenedores.");
      const items = input ? (i.agregar && prev ? mergeItems(prev.items, input.items) : input.items) : prev!.items;
      const decisions = [...(prev?.decisions ?? []).filter((d) => !decisionsFrom(i.decisiones).some((x) => x.key === d.key)), ...decisionsFrom(i.decisiones)];
      if (items.length > MAX_CONTAINERS) throw new ToolError(`Son ${items.length} contenedores; el máximo por vez es ${MAX_CONTAINERS}. Hazlo en dos partes.`);
      const lines = items.reduce((s, it) => s + it.lines.length, 0);
      if (lines > MAX_LINES) throw new ToolError(`Son ${lines} líneas de productos; el máximo por vez es ${MAX_LINES}.`);
      await saveDraft(ctx, { items, decisions, source: input?.source ?? prev?.source ?? "lista" });

      const { plan, existing, missing, problems } = await planBatch(items, decisions, matchProduct);
      const locs = (await listLocations()).filter((l) => l.active);
      const loc = locs.find((l) => l.id === Number(i.bodega_id));
      const read = { contenedores_leidos: items.length, lineas_leidas: lines, por_crear: plan.items.length, fuente: input?.source ?? prev?.source };
      if (!plan.items.length && existing.length) {
        return { ...read, ya_existen: existing.map((e) => e.container), instruccion: "Todos los contenedores de la lista ya existen. Si traen cambios (fechas, BL, llegada), usa proponer_actualizar_contenedores con la misma fuente." };
      }
      if (!plan.items.length) throw new ToolError("No quedó ningún contenedor para crear: revisa la lista.");
      if (missing.length || !loc) {
        return {
          ...read,
          ...(missing.length ? {
            faltan_productos: missing.slice(0, 40).map((m) => ({ clave: m.key, referencia: m.referencia, descripcion: m.descripcion, contenedores: m.contenedores.slice(0, 5), parecidos: m.opciones })),
            ...(missing.length > 40 ? { y_mas: missing.length - 40 } : {}),
          } : {}),
          ...(!loc ? { falta_bodega: true, bodegas: locs.map((l) => ({ bodega_id: l.id, nombre: l.name })) } : {}),
          ya_existen: existing.map((e) => e.container), problemas: problems.slice(0, 15),
          instruccion: [
            missing.length ? "Muéstrale al dueño los productos que no encontré (agrupados, cortos) y pregúntale por cada uno: ¿es uno de los parecidos (producto_id) o lo creo nuevo (nombre y unidad)? No decidas por él." : "",
            !loc ? "Pregúntale a qué bodega llegan estos contenedores." : "",
            "Con sus respuestas llama de nuevo solo con bodega_id y decisiones (clave de cada faltante): la lista queda guardada.",
          ].filter(Boolean).join(" "),
        };
      }
      return propose(ctx, "contenedores_lote", { locationId: loc.id, plan }, summaryOf(plan, loc.name, existing, problems));
    },
  },
  {
    name: "proponer_actualizar_contenedores",
    description: "Prepara ACTUALIZAR contenedores que ya existen con una versión nueva de la lista (Excel/CSV con columnas, o PDF/foto/texto en «contenedores»): número real del que estaba POR ASIGNAR, BL, fechas (ETD, ETA, pedido), puerto, origen, incoterm, proveedor si no tenía, si llegó a puerto (llegada) y si se nacionalizó. Solo cambia lo que es distinto; no toca productos. Solo administradores. NO guarda hasta confirmar.",
    schema: obj({
      archivo: int("Número del Excel/CSV en «Archivos que te mandó»; 0 si no"),
      hoja: str(""), fila_encabezado: int("0 = la busca sola"), columnas: COLUMNS,
      contenedores: { type: "array", description: "Si viene de PDF, foto o texto", items: CONTAINER },
    }, []),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores cambian contenedores.");
      const input = await readInput(i, ctx);
      if (!input) throw new ToolError("Pasa el archivo (archivo + columnas) o los contenedores con sus datos nuevos.");
      const { changes, notFound, closed } = await planUpdates(input.items);
      if (!changes.length) return { sin_cambios: true, no_encontrados: notFound, ya_recibidos: closed, instruccion: notFound.length ? "Ninguno de los existentes cambió. Los no encontrados son nuevos: se crean con proponer_contenedores_lote." : "No hay nada que cambiar: la lista coincide con lo que ya está." };
      const summary = [`Actualizar ${changes.length} contenedor${changes.length === 1 ? "" : "es"}:`, ...changes.map((c) => `• ${c.container}: ${c.lines.join(" · ")}`),
        ...(notFound.length ? [`No existen (no se tocan): ${notFound.join(", ")}`] : [])].join("\n");
      return propose(ctx, "actualizar_contenedores", { changes }, summary);
    },
  },
];

export const SHIPMENT_EXEC: Record<string, (d: Record<string, unknown>, u: SofiaUser, summary: string) => Promise<string>> = {
  async contenedores_lote(d, u) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores crean contenedores.");
    const created = await createBatch(d.plan as Plan, Number(d.locationId), u.id);
    await dropDraft(u.id);
    return `Listo ✅ Creé ${created.length} contenedor${created.length === 1 ? "" : "es"}: ${created.map((c) => c.container).join(", ")}.\n`
      + "Cuando tengas los documentos (BL, factura, lista de empaque…) mándamelos y dime de qué contenedor son: los guardo en cada uno. Te aviso 3 días antes de cada llegada.";
  },
  async actualizar_contenedores(d, u) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores cambian contenedores.");
    const r = await applyUpdates(d.changes as Change[]);
    if (!r.ok) throw new ToolError(`no pude actualizar ninguno:\n${r.bad.join("\n")}`);
    return `Listo ✅ Actualicé ${r.ok} contenedor${r.ok === 1 ? "" : "es"}.${r.bad.length ? `\n\nNo pude con:\n${r.bad.map((b) => `• ${b}`).join("\n")}` : ""}`;
  },
};
