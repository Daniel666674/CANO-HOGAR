// Sofía sends documents and drafts, not only text: PDFs (quote, order, remisión, account statement, the monthly
// report), collection messages ready to forward to each customer, and sales for any period. Everything here only
// reads: nothing is saved, so no "¿Confirmo?". What she sends goes to the person writing, never to a customer.
import { and, eq, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, shipments } from "@/db/schema";
import { monthReportPdf, orderPdf, purchaseOrderPdf, quotePdf, statementPdf, valueReportPdf } from "@/lib/documents";
import { getQuote, quoteLabel } from "@/lib/quotes";
import { customersToCall } from "@/lib/home";
import { orderLabel, remisionLabel } from "@/lib/sales";
import { recordReminder, reminderFor } from "@/lib/reminders";
import { addDays, monthName, pct, periodStats, previousMonth, topIn } from "@/lib/owner-report";
import { money, todayISO } from "@/lib/format";
import { orderFor, orderId } from "@/lib/sofia/ops";
import { ToolError, int, isAdmin, isWh, obj, propose, seesPrices, str, norm, type SofiaUser, type ToolCtx, type ToolDef } from "@/lib/sofia/toolkit";
import { getShipment, listShipments, SHIPMENT_STATUS_LABEL } from "@/lib/imports";
import { addShipmentFile, ensureDoc, getShipmentFile, listShipmentFiles, sizeLabel, sniff } from "@/lib/shipment-files";
import { downloadMedia } from "@/lib/sofia/whatsapp";
import { InventoryError } from "@/lib/inventory";

const enm = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const bool = (description: string) => ({ type: "boolean", description });
/** WhatsApp takes up to 100 MB per file; keep one answer reasonable. */
const MAX_SEND_FILES = 10, MAX_SEND_BYTES = 40_000_000;

/** The container someone means: by id, or by container number, BL or supplier (closed ones included, not cancelled). */
async function findShipment(id: number, text: string) {
  if (id) {
    const s = await getShipment(id);
    if (!s || s.status === "cancelled") throw new ToolError(`No existe el contenedor con id ${id}.`);
    return s;
  }
  const t = text.trim();
  if (!t) throw new ToolError("¿Qué contenedor? Dime el número del contenedor, el BL o el proveedor.");
  let rows = await listShipments({ q: t });
  if (!rows.length) {
    // "TGHU0489764" vs "TGHU 048976-4": compare letters and digits only.
    const key = t.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (key.length >= 4) {
      const ids = (await db.select({ id: shipments.id }).from(shipments).where(and(ne(shipments.status, "cancelled"),
        or(sql`regexp_replace(upper(${shipments.container}), '[^A-Z0-9]', '', 'g') like ${"%" + key + "%"}`, sql`regexp_replace(upper(coalesce(${shipments.blNumber}, '')), '[^A-Z0-9]', '', 'g') like ${"%" + key + "%"}`))).limit(8)).map((r) => r.id);
      rows = ids.length ? (await listShipments({})).filter((r) => ids.includes(r.id)) : [];
    }
  }
  if (!rows.length) throw new ToolError(`No encontré un contenedor con «${t}». Prueba con el número del contenedor, el BL o el proveedor.`);
  if (rows.length > 1) {
    const k = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const exact = rows.filter((r) => k(r.container) === k(t) || (r.blNumber && k(r.blNumber) === k(t)));
    if (exact.length !== 1) return { many: rows.slice(0, 8).map((r) => ({ contenedor_id: r.id, contenedor: r.container, proveedor: r.supplier, estado: SHIPMENT_STATUS_LABEL[r.status], eta: r.eta })) };
    rows = exact;
  }
  return (await getShipment(rows[0].id))!;
}

function attach(ctx: ToolCtx, doc: { bytes: Uint8Array; name: string }, caption?: string) {
  (ctx.outbox ??= []).push({ type: "doc", name: doc.name, bytes: doc.bytes, caption });
}

/** A seller may only collect from customers with overdue remisiones on their own orders. */
async function mayCollect(u: SofiaUser, customerId: number) {
  if (isAdmin(u)) return true;
  if (u.role !== "vendedor") return false;
  return (await customersToCall(u.id, 200)).some((c) => c.id === customerId);
}

export const DOC_TOOLS: ToolDef[] = [
  {
    name: "documentos_contenedor",
    description: "Documentos de un contenedor de importación (BL, factura comercial, lista de empaque, declaración de importación, certificados…): cuáles están recibidos, cuáles faltan y qué archivos hay guardados. Con enviar=true manda los archivos por este WhatsApp a la persona que escribe, justo después de tu mensaje; con documento filtra cuáles (ej. 'BL', 'factura'). Si hay varios contenedores parecidos, devuelve la lista para preguntar cuál.",
    schema: obj({
      contenedor: str("Número del contenedor, BL o proveedor"),
      contenedor_id: int("Si ya lo sabes; 0 si no"),
      documento: str("Solo estos documentos (ej. 'BL', 'factura', 'declaración'); vacío = todos"),
      enviar: bool("true = mandar los archivos por WhatsApp"),
    }, []),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Los documentos de importación no están disponibles para tu rol.");
      const s = await findShipment(Number(i.contenedor_id) || 0, String(i.contenedor ?? ""));
      if ("many" in s) return { varios: s.many, instruccion: "Hay varios contenedores: pregunta cuál (o usa contenedor_id)." };
      const files = await listShipmentFiles(s.id);
      const want = norm(String(i.documento ?? "").trim());
      const docLabel = new Map(s.docs.map((d) => [d.id, d.label]));
      const matches = (f: (typeof files)[number]) => !want || norm(`${docLabel.get(f.docId ?? 0) ?? ""} ${f.name}`).includes(want)
        || want.split(/\s+/).every((w) => norm(`${docLabel.get(f.docId ?? 0) ?? ""} ${f.name}`).includes(w));
      const chosen = files.filter(matches);
      let sent: string[] = [], skipped = 0;
      if (i.enviar === true) {
        let total = 0;
        for (const f of chosen) {
          if (sent.length >= MAX_SEND_FILES || total + f.bytes > MAX_SEND_BYTES) { skipped++; continue; }
          const full = await getShipmentFile(f.id);
          if (!full) continue;
          (ctx.outbox ??= []).push({ type: "doc", name: f.name, bytes: new Uint8Array(full.data), mime: f.mime, caption: `${docLabel.get(f.docId ?? 0) ?? "Documento"} · ${s.container}` });
          sent.push(f.name); total += f.bytes;
        }
      }
      return {
        contenedor_id: s.id, contenedor: s.container, proveedor: s.supplier?.name ?? null, estado: SHIPMENT_STATUS_LABEL[s.status], bl: s.blNumber,
        nacionalizado: s.nationalized, plazo_documentos: s.clock.label,
        documentos: s.docs.map((d) => ({
          documento_id: d.id, documento: d.label, recibido: d.receivedOn ?? "pendiente", numero: d.number, obligatorio: d.required,
          archivos: files.filter((f) => f.docId === d.id).map((f) => `${f.name} (${sizeLabel(f.bytes)})`),
        })),
        otros_archivos: files.filter((f) => f.docId == null).map((f) => `${f.name} (${sizeLabel(f.bytes)})`),
        ...(i.enviar === true ? {
          enviados: sent,
          ...(skipped ? { no_enviados: skipped, nota: "Eran muchos o muy pesados: pide los que faltan por nombre." } : {}),
          ...(!sent.length ? { nota: files.length ? "Ningún archivo coincide con ese documento." : "Este contenedor no tiene archivos guardados todavía: se suben en la app (pestaña Documentos del contenedor) o reenviándomelos aquí." } : {}),
        } : {}),
      };
    },
  },
  {
    name: "proponer_guardar_documento",
    description: "Guarda en un contenedor de importación los PDF, fotos, Word o Excel que la persona mandó por WhatsApp (los de la lista «Archivos que te mandó»; pueden ser varios a la vez). Cada archivo va a un documento de la lista del contenedor (documento_id de documentos_contenedor; si estaba pendiente queda recibido), a un documento nuevo que se crea con ese nombre (nuevo_documento, ej. 'Certificado de origen', 'Póliza de seguro', 'Declaración de importación'; si ya existe uno con ese nombre se usa ese), o a otros archivos (documento_id 0 y nuevo_documento vacío). Sin archivos = todos los de la lista como otros archivos. Se guarda solo cuando la persona confirme.",
    schema: obj({
      contenedor_id: int("De documentos_contenedor"),
      archivos: {
        type: "array", description: "Un elemento por archivo a guardar",
        items: obj({
          archivo: int("Número del archivo en la lista «Archivos que te mandó» (1 = el más viejo)"),
          documento_id: int("Documento de la lista del contenedor; 0 si es nuevo u otro archivo"),
          nuevo_documento: str("Nombre del documento nuevo (ej. 'Certificado de origen'); vacío si no aplica"),
          nombre: str("Nombre del archivo (ej. 'Certificado de origen MSKU2207814'); vacío = automático"),
        }, ["archivo"]),
      },
    }, ["contenedor_id"]),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Los documentos de importación no están disponibles para tu rol.");
      const list = ctx.attachments ?? [];
      if (!list.length) throw new ToolError("No veo archivos recientes sin guardar: pídele que mande los archivos (PDF, fotos, Word o Excel) por aquí y luego los guardas.");
      const s = await findShipment(Number(i.contenedor_id) || 0, "");
      if ("many" in s) throw new ToolError("Dime cuál contenedor.");
      const asked = Array.isArray(i.archivos) && i.archivos.length ? (i.archivos as Record<string, unknown>[]) : list.map((_, k): Record<string, unknown> => ({ archivo: k + 1 }));
      const seen = new Set<number>();
      const items = asked.map((x) => {
        const n = Number(x.archivo) || 0;
        const a = list[n - 1];
        if (!a) throw new ToolError(`No hay archivo número ${n}: la lista tiene ${list.length}.`);
        if (seen.has(n)) throw new ToolError(`El archivo ${n} está dos veces.`);
        seen.add(n);
        const docId = Number(x.documento_id) || 0;
        const doc = docId ? s.docs.find((d) => d.id === docId) : null;
        if (docId && !doc) throw new ToolError(`El documento ${docId} no es de este contenedor. Consulta la lista con documentos_contenedor.`);
        const nuevo = doc ? "" : String(x.nuevo_documento ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        const same = nuevo ? s.docs.find((d) => norm(d.label).replace(/\s*\(.*\)$/, "") === norm(nuevo)) : null;
        const target = doc ?? same ?? null;
        const nombre = String(x.nombre ?? "").trim().slice(0, 80) || (a.kind === "document" ? a.name : null) || null;
        const what = a.kind === "image" ? `foto ${n}` : `«${a.name ?? `archivo ${n}`}»`;
        const where = target ? `como «${target.label}»${target.receivedOn ? "" : " (queda recibido)"}` : nuevo ? `como documento nuevo «${nuevo}»` : "en otros archivos";
        return { mediaId: a.mediaId, name: nombre, docId: target?.id ?? null, newLabel: target ? null : nuevo || null, line: `${what} ${where}` };
      });
      return propose(ctx, "guardar_documento", { shipmentId: s.id, items: items.map(({ line: _l, ...it }) => it) },
        items.length === 1 ? `Guardar ${items[0].line} en el contenedor ${s.container}`
          : `Guardar ${items.length} archivos en el contenedor ${s.container}:\n${items.map((it) => `• ${it.line}`).join("\n")}`);
    },
  },
  {
    name: "enviar_documento",
    description: "Envía un PDF por este mismo WhatsApp a la persona que escribe (para que lo revise o se lo reenvíe al cliente): cotizacion (número COT), pedido (confirmación del pedido, número PED), remision (número PED o REM del pedido despachado), estado_cuenta (cliente_id), informe_mes (informe mensual del dueño, mes AAAA-MM; solo administradores) o valor_sofia («lo que Sofía hizo»: mensajes atendidos, horas ahorradas y su valor en el mes AAAA-MM; solo administradores), orden_compra (número OC, para revisarla y mandársela al proveedor; solo administradores). Después de usarla di en una frase qué le mandaste; el PDF llega justo después de tu mensaje.",
    schema: obj({
      tipo: enm(["cotizacion", "pedido", "remision", "estado_cuenta", "informe_mes", "valor_sofia", "orden_compra"]),
      numero: str("Número de la cotización, del pedido o de la orden de compra (ej. 'COT-00030', 'PED-00145', 'OC-00012', '145'); vacío si no aplica"),
      cliente_id: int("Para estado_cuenta; 0 si no aplica"),
      mes: str("Para informe_mes y valor_sofia: AAAA-MM; vacío = el mes pasado"),
    }, ["tipo"]),
    allowed: () => true,
    async run(i, ctx) {
      const u = ctx.user;
      const tipo = String(i.tipo ?? "");
      if (tipo === "cotizacion") {
        if (!seesPrices(u)) throw new ToolError("Las cotizaciones no están disponibles para tu rol.");
        const id = Number(String(i.numero ?? "").replace(/\D/g, ""));
        if (!id) throw new ToolError("Dime el número de la cotización (COT-…). Puedes buscarla con cotizaciones.");
        const q = await getQuote(id);
        if (!q) throw new ToolError(`No existe la cotización ${quoteLabel(id)}.`);
        if (u.role === "vendedor" && q.sellerId !== u.id) throw new ToolError("Esa cotización es de otro vendedor.");
        const doc = await quotePdf(id);
        if (!doc) throw new ToolError("No pude armar esa cotización.");
        attach(ctx, doc, `${quoteLabel(id)} · ${q.customer.name}`);
        return { enviado: doc.name, cliente: q.customer.name, total: money(q.totalCents) };
      }
      if (tipo === "pedido" || tipo === "remision") {
        const o = await orderFor(u, orderId(i.numero));
        if (tipo === "remision" && !o.remisionNumber) throw new ToolError(`${orderLabel(o.id)} todavía no se ha despachado: no tiene remisión. ¿Te mando la confirmación del pedido?`);
        const doc = await orderPdf(o.id, tipo === "remision" ? "rem" : "ped", seesPrices(u));
        if (!doc) throw new ToolError("No pude armar ese documento.");
        attach(ctx, doc, `${tipo === "remision" ? remisionLabel(o.remisionNumber) : orderLabel(o.id)} · ${o.customer.name}`);
        return { enviado: doc.name, cliente: o.customer.name, con_precios: seesPrices(u) };
      }
      if (tipo === "estado_cuenta") {
        const id = Number(i.cliente_id) || 0;
        if (!id) throw new ToolError("¿De qué cliente? Búscalo con buscar_clientes y usa su cliente_id.");
        if (!(await mayCollect(u, id))) throw new ToolError(u.role === "vendedor" ? "Solo puedes pedir el estado de cuenta de tus clientes con saldo vencido." : "Los estados de cuenta solo los ven administradores y vendedores.");
        const doc = await statementPdf(id);
        if (!doc) throw new ToolError(`No existe el cliente con id ${id}.`);
        attach(ctx, doc);
        return { enviado: doc.name };
      }
      if (tipo === "informe_mes" || tipo === "valor_sofia") {
        if (!isAdmin(u)) throw new ToolError("Los informes del mes son solo para administradores.");
        const ym = String(i.mes ?? "").trim() || previousMonth();
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ToolError("El mes va como AAAA-MM, por ejemplo 2026-11.");
        if (ym > todayISO().slice(0, 7)) throw new ToolError("Ese mes todavía no ha empezado.");
        if (tipo === "valor_sofia") {
          const doc = await valueReportPdf(ym);
          attach(ctx, doc, `🤖 Lo que Sofía hizo en ${monthName(ym)}`);
          return { enviado: doc.name, mes: monthName(ym), parcial: ym === todayISO().slice(0, 7) };
        }
        const doc = await monthReportPdf(ym);
        attach(ctx, doc, `📊 Informe de ${monthName(ym)}`);
        return { enviado: doc.name, mes: monthName(ym), parcial: ym === todayISO().slice(0, 7) };
      }
      if (tipo === "orden_compra") {
        if (!isAdmin(u)) throw new ToolError("Las órdenes de compra (con costos) son solo para administradores.");
        const id = Number(String(i.numero ?? "").replace(/\D/g, "")) || 0;
        if (!id) throw new ToolError("¿Qué orden de compra? Dime el número (OC-00012).");
        const doc = await purchaseOrderPdf(id);
        if (!doc) throw new ToolError(`No existe la orden de compra ${id}.`);
        attach(ctx, doc, `🧾 ${doc.name.replace(/\.pdf$/, "")}`);
        return { enviado: doc.name };
      }
      throw new ToolError("Tipo de documento no válido.");
    },
  },
  {
    name: "preparar_cobros",
    description: "Prepara los mensajes de cobro para los clientes con cartera vencida: uno por cliente, con lo que debe, cada remisión y el enlace a su estado de cuenta. Se envían a la persona que escribe, cada uno en un mensaje aparte, listos para reenviar o copiar al cliente (Sofía no le escribe al cliente). Administradores: todos; vendedores: sus clientes. Después de usarla, NO repitas los mensajes: di cuántos mandaste y, para cada cliente, el enlace abrir_chat para escribirle.",
    schema: obj({
      cliente_id: int("Un cliente puntual; 0 = los que más deben"),
      dias_minimos: int("Solo clientes con algo vencido hace al menos estos días (por defecto 1)"),
      maximo: int("Cuántos clientes como máximo (por defecto 5, máximo 10)"),
    }, []),
    allowed: (u) => u.role === "admin" || u.role === "vendedor",
    async run(i, ctx) {
      const u = ctx.user;
      if (u.role !== "admin" && u.role !== "vendedor") throw new ToolError("La cartera no está disponible para tu rol.");
      const one = Number(i.cliente_id) || 0;
      const min = Math.max(1, Number(i.dias_minimos) || 1);
      const max = Math.min(10, Math.max(1, Number(i.maximo) || 5));
      let list = (await customersToCall(u.role === "vendedor" ? u.id : undefined, 200)).filter((c) => c.days >= min);
      if (one) {
        if (!(await mayCollect(u, one))) {
          const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, one));
          if (!c) throw new ToolError(`No existe el cliente con id ${one}.`);
          if (u.role === "vendedor") throw new ToolError("Ese cliente no tiene remisiones vencidas de tus pedidos.");
        }
        list = list.filter((c) => c.id === one);
        if (!list.length && isAdmin(u)) list = [{ id: one, name: "", contact: null, phone: null, docs: 0, total: 0, days: 0 }];
      }
      const out = [];
      for (const c of list.slice(0, max)) {
        const r = await reminderFor(c.id);
        if (!r) continue;
        (ctx.outbox ??= []).push({ type: "text", body: r.message });
        if (!ctx.dryRun && r.total > 0) await recordReminder(c.id, u.id, r.total);
        out.push({
          cliente_id: r.customer.id, cliente: r.customer.name, debe: money(r.total), vencido: money(r.overdue), dias_vencida_max: c.days || null,
          telefono: r.customer.phone, abrir_chat: r.phone ? `https://wa.me/${r.phone}` : "sin celular registrado: reenvíalo eligiendo el contacto",
        });
      }
      if (!out.length) return { mensajes: 0, nota: one ? "Ese cliente no tiene saldos pendientes." : `No hay clientes con cartera vencida hace ${min} días o más. 🎉` };
      return {
        mensajes: out.length, clientes: out,
        quedan: Math.max(0, list.length - max) || undefined,
        instruccion: "Los mensajes ya salen aparte, uno por cliente. No los repitas: resume y da los enlaces abrir_chat.",
      };
    },
  },
  {
    name: "ventas_periodo",
    description: "Ventas despachadas entre dos fechas comparadas con el periodo anterior de igual duración: ventas, pedidos, clientes, cobrado, margen (administradores), mejores clientes y productos. Para 'la semana pasada', 'esta quincena', 'en octubre'. Vendedores: sus ventas.",
    schema: obj({ desde: str("AAAA-MM-DD"), hasta: str("AAAA-MM-DD; vacío = hoy") }, ["desde"]),
    allowed: seesPrices,
    async run(i, { user }) {
      if (!seesPrices(user)) throw new ToolError("Las ventas no están disponibles para tu rol.");
      const from = String(i.desde ?? "").trim(), to = String(i.hasta ?? "").trim() || todayISO();
      if (!ISO.test(from) || !ISO.test(to)) throw new ToolError("Las fechas van como AAAA-MM-DD.");
      if (from > to) throw new ToolError("La fecha inicial es posterior a la final.");
      const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
      if (days > 400) throw new ToolError("Pide un periodo de máximo un año.");
      const seller = user.role === "vendedor" ? user.id : undefined;
      const [cur, prev, top] = await Promise.all([
        periodStats(from, to, seller), periodStats(addDays(from, -days), addDays(from, -1), seller), topIn(from, to, 5, seller),
      ]);
      const vs = (a: number, b: number) => { const p = pct(a, b); return p == null ? "sin comparación" : `${p > 0 ? "+" : ""}${p}%`; };
      return {
        periodo: `${from} a ${to} (${days} días)`, comparado_con: `${addDays(from, -days)} a ${addDays(from, -1)}`,
        ventas: money(cur.sales), ventas_vs_anterior: vs(cur.sales, prev.sales), ventas_anterior: money(prev.sales),
        pedidos: cur.orders, clientes: cur.customers,
        cobrado: money(cur.collected), cobrado_vs_anterior: vs(cur.collected, prev.collected),
        ...(isAdmin(user) && cur.marginPct != null ? { margen_pct: Math.round(cur.marginPct * 10) / 10 } : {}),
        mejores_clientes: top.customers.map((c) => ({ cliente: c.name, ventas: money(c.total), pedidos: c.orders })),
        mas_vendidos: top.products.map((p) => ({ producto: p.name, cantidad: p.qty, ventas: money(p.total) })),
      };
    },
  },
];

/* ───────────── Confirmed with «sí» ───────────── */

export const DOC_EXEC: Record<string, (d: Record<string, unknown>, u: SofiaUser, summary: string) => Promise<string>> = {
  async guardar_documento(d, u) {
    if (!isWh(u)) throw new ToolError("Tu rol no guarda documentos de importación.");
    type Item = { mediaId: string; name: string | null; docId: number | null; newLabel?: string | null };
    const items: Item[] = Array.isArray(d.items) ? (d.items as Item[]) : [{ mediaId: String(d.mediaId), name: (d.name as string | null) ?? null, docId: (d.docId as number | null) ?? null }];
    const shipmentId = Number(d.shipmentId);
    const ok: string[] = [], bad: string[] = [];
    for (const it of items) {
      const label = it.name ?? it.newLabel ?? "archivo";
      try {
        const got = await downloadMedia(String(it.mediaId));
        if (!got.ok) throw new ToolError(`no lo pude descargar de WhatsApp (${got.why}); mándamelo otra vez`);
        if (!sniff(got.data)) throw new ToolError("no es PDF, foto, Word ni Excel (o tiene macros)");
        const docId = it.docId ?? (it.newLabel ? (await ensureDoc(shipmentId, it.newLabel)).id : null);
        const r = await addShipmentFile({ shipmentId, docId, name: it.name, data: got.data, userId: u.id, source: "whatsapp", waMediaId: String(it.mediaId) });
        ok.push(`«${r.name}»${r.docLabel ? ` como ${r.docLabel}` : " en otros archivos"}${r.marked ? " (marcado recibido)" : ""}`);
      } catch (e) {
        if (e instanceof ToolError || e instanceof InventoryError) bad.push(`«${label}»: ${e.message}`);
        else throw e;
      }
    }
    if (!ok.length) throw new ToolError(bad.length === 1 ? bad[0].replace(/^«[^»]*»: /, "") : `no pude guardar ninguno:\n${bad.join("\n")}`);
    const head = ok.length === 1 ? `Listo ✅ Guardé ${ok[0]}.` : `Listo ✅ Guardé ${ok.length} archivos:\n${ok.map((x) => `• ${x}`).join("\n")}`;
    return `${head}${bad.length ? `\n\nNo pude guardar:\n${bad.map((x) => `• ${x}`).join("\n")}` : ""}\nYa están en la app, en la pestaña Documentos del contenedor, y te los mando cuando me los pidas.`;
  }
};
