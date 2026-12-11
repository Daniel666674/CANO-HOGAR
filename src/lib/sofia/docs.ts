// Sofía sends documents and drafts, not only text: PDFs (quote, order, remisión, account statement, the monthly
// report), collection messages ready to forward to each customer, and sales for any period. Everything here only
// reads: nothing is saved, so no "¿Confirmo?". What she sends goes to the person writing, never to a customer.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { monthReportPdf, orderPdf, quotePdf, statementPdf } from "@/lib/documents";
import { getQuote, quoteLabel } from "@/lib/quotes";
import { customersToCall } from "@/lib/home";
import { orderLabel, remisionLabel } from "@/lib/sales";
import { recordReminder, reminderFor } from "@/lib/reminders";
import { addDays, monthName, pct, periodStats, previousMonth, topIn } from "@/lib/owner-report";
import { money, todayISO } from "@/lib/format";
import { orderFor, orderId } from "@/lib/sofia/ops";
import { ToolError, int, isAdmin, obj, seesPrices, str, type SofiaUser, type ToolCtx, type ToolDef } from "@/lib/sofia/toolkit";

const enm = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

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
    name: "enviar_documento",
    description: "Envía un PDF por este mismo WhatsApp a la persona que escribe (para que lo revise o se lo reenvíe al cliente): cotizacion (número COT), pedido (confirmación del pedido, número PED), remision (número PED o REM del pedido despachado), estado_cuenta (cliente_id) o informe_mes (informe mensual del dueño, mes AAAA-MM; solo administradores). Después de usarla di en una frase qué le mandaste; el PDF llega justo después de tu mensaje.",
    schema: obj({
      tipo: enm(["cotizacion", "pedido", "remision", "estado_cuenta", "informe_mes"]),
      numero: str("Número de la cotización o del pedido (ej. 'COT-00030', 'PED-00145', '145'); vacío si no aplica"),
      cliente_id: int("Para estado_cuenta; 0 si no aplica"),
      mes: str("Para informe_mes: AAAA-MM; vacío = el mes pasado"),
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
      if (tipo === "informe_mes") {
        if (!isAdmin(u)) throw new ToolError("El informe mensual es solo para administradores.");
        const ym = String(i.mes ?? "").trim() || previousMonth();
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ToolError("El mes va como AAAA-MM, por ejemplo 2026-11.");
        if (ym > todayISO().slice(0, 7)) throw new ToolError("Ese mes todavía no ha empezado.");
        const doc = await monthReportPdf(ym);
        attach(ctx, doc, `📊 Informe de ${monthName(ym)}`);
        return { enviado: doc.name, mes: monthName(ym), parcial: ym === todayISO().slice(0, 7) };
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
          cliente: r.customer.name, debe: money(r.total), vencido: money(r.overdue), dias_vencida_max: c.days || null,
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
