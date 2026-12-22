// PDF documents sent to customers: remisión, order confirmation and account statement.
// Drawn with pdf-lib's built-in fonts (no files to load), letter size.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { customerSummaries, getOrder, listPayments, openReceivables, orderLabel, remisionLabel, PAYMENT_METHOD_LABEL, type OrderDetail } from "@/lib/sales";
import { daysAgoISO, todayISO } from "@/lib/format";
import { metersText, unitShort } from "@/lib/units";

/** "Tela embosada 1 cm · 2.000 m" when the line is fabric in rolls with known meters per roll. */
const withMeters = (name: string, q: number, unit: string, mpr: number | null | undefined, approx = false) => {
  const m = metersText(q, unit, mpr, approx);
  return m ? `${name} · ${m}` : name;
};
import { company } from "@/lib/settings";
import { getQuote, quoteLabel } from "@/lib/quotes";
import { getPurchaseOrder, poLabel } from "@/lib/purchase-orders";
import { monthReport } from "@/lib/owner-report";
import { humanLine, humanRows, valueHeadline, valueReport } from "@/lib/sofia/value";

const GOLD = rgb(0.72, 0.53, 0.17), INK = rgb(0.14, 0.1, 0.07), MUTED = rgb(0.46, 0.41, 0.35), LINE = rgb(0.85, 0.81, 0.75), BAND = rgb(0.96, 0.94, 0.9), RED = rgb(0.7, 0.15, 0.12);
const W = 612, H = 792, M = 42;
const TZ = "America/Bogota";

const money = (cents: number) => "$ " + new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(Math.round(cents / 100));
const qty = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
/** Accepts a Date, a "YYYY-MM-DD" day or a raw database timestamp ("YYYY-MM-DD hh:mm:ss", UTC). */
const day = (d: Date | string) => {
  const isDay = typeof d === "string" && d.length === 10;
  const v = typeof d !== "string" ? d : isDay ? new Date(d + "T00:00:00Z") : new Date(d.replace(" ", "T") + (/[Z+]/.test(d.slice(10)) ? "" : "Z"));
  return new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: isDay ? "UTC" : TZ }).format(v);
};
/** Short form for table columns: 04/12/2026. */
const dshort = (d: Date | string) => {
  const isDay = typeof d === "string" && d.length === 10;
  const v = typeof d !== "string" ? d : isDay ? new Date(d + "T00:00:00Z") : new Date(d.replace(" ", "T") + (/[Z+]/.test(d.slice(10)) ? "" : "Z"));
  return new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: isDay ? "UTC" : TZ }).format(v);
};
const dayTime = (d: Date) => new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: TZ }).format(d);

interface Col { title: string; w: number; align?: "left" | "right" }

class Doc {
  pdf!: PDFDocument; page!: PDFPage; y = 0; reg!: PDFFont; bold!: PDFFont; serif!: PDFFont;
  co!: Awaited<ReturnType<typeof company>>;
  private ok = new Map<string, boolean>();
  static async create(title: string) {
    const d = new Doc();
    d.pdf = await PDFDocument.create();
    d.co = await company();
    d.pdf.setTitle(title); d.pdf.setAuthor(d.co.name); d.pdf.setCreator(`${d.co.name} · Inventario`);
    [d.reg, d.bold, d.serif] = await Promise.all([d.pdf.embedFont(StandardFonts.Helvetica), d.pdf.embedFont(StandardFonts.HelveticaBold), d.pdf.embedFont(StandardFonts.TimesRomanBold)]);
    d.newPage();
    return d;
  }
  /** Keeps only characters the built-in fonts can draw (Spanish letters are fine; emoji and symbols are not). */
  clean(s: string, f: PDFFont = this.reg) {
    return [...String(s).replace(/[  ]/g, " ").replace(/[−–]/g, "-")].map((ch) => {
      let v = this.ok.get(ch);
      if (v == null) { try { f.widthOfTextAtSize(ch, 10); v = true; } catch { v = false; } this.ok.set(ch, v); }
      return v ? ch : "";
    }).join("");
  }
  newPage() { this.page = this.pdf.addPage([W, H]); this.y = H - M; }
  ensure(h: number) { if (this.y - h < M + 30) this.newPage(); }
  text(s: string, x: number, y: number, o: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; maxW?: number; align?: "left" | "right" } = {}) {
    const font = o.font ?? this.reg, size = o.size ?? 9.5;
    let t = this.clean(s, font);
    if (o.maxW) while (t.length > 1 && font.widthOfTextAtSize(t, size) > o.maxW) t = t.slice(0, -2) + "…";
    const w = font.widthOfTextAtSize(t, size);
    this.page.drawText(t, { x: o.align === "right" ? x - w : x, y, size, font, color: o.color ?? INK });
  }
  /** Wrapped paragraph; returns the height used. */
  para(s: string, x: number, maxW: number, o: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb> } = {}) {
    const font = o.font ?? this.reg, size = o.size ?? 9.5, lh = size * 1.35;
    const words = this.clean(s, font).split(/\s+/);
    let line = "";
    for (const w of words) {
      const next = line ? line + " " + w : w;
      if (font.widthOfTextAtSize(next, size) > maxW && line) { this.ensure(lh); this.text(line, x, this.y, o); this.y -= lh; line = w; }
      else line = next;
    }
    if (line) { this.ensure(lh); this.text(line, x, this.y, o); this.y -= lh; }
  }
  header(title: string, lines: string[], right?: { label: string; value: string; color?: ReturnType<typeof rgb> }) {
    const p = this.page;
    this.text(this.co.name, M, this.y - 22, { size: 26, font: this.serif, color: GOLD, maxW: 300 });
    this.text("LENCERÍA DE HOGAR", M + 1, this.y - 36, { size: 7.5, font: this.bold, color: MUTED });
    const co = [this.co.idLine, this.co.contactLine].filter(Boolean);
    co.forEach((l, i) => this.text(l, M + 1, this.y - 49 - i * 10, { size: 7.5, color: MUTED, maxW: 300 }));
    this.text(title, W - M, this.y - 16, { size: 15, font: this.bold, align: "right" });
    lines.forEach((l, i) => this.text(l, W - M, this.y - 31 - i * 12, { size: 9, color: MUTED, align: "right" }));
    this.y -= Math.max(50 + co.length * 10, 34 + lines.length * 12);
    p.drawRectangle({ x: M, y: this.y, width: W - 2 * M, height: 1.6, color: GOLD });
    this.y -= 18;
    if (right) {
      this.text(right.label, W - M, this.y, { size: 8, font: this.bold, color: MUTED, align: "right" });
      this.text(right.value, W - M, this.y - 16, { size: 15, font: this.bold, color: right.color ?? INK, align: "right" });
      this.y -= 40;
    }
  }
  /** Blocks of "label / lines" side by side. */
  parties(blocks: { label: string; lines: string[] }[]) {
    const w = (W - 2 * M) / blocks.length, top = this.y;
    let low = top;
    blocks.forEach((b, i) => {
      const x = M + i * w;
      this.text(b.label.toUpperCase(), x, top, { size: 7.5, font: this.bold, color: MUTED });
      b.lines.filter(Boolean).forEach((l, j) => { this.text(l, x, top - 14 - j * 12, { size: 9.5, font: j === 0 ? this.bold : this.reg, maxW: w - 12 }); low = Math.min(low, top - 14 - j * 12); });
    });
    this.y = low - 22;
  }
  table(cols: Col[], rows: string[][], o: { foot?: string[][]; rowColor?: (i: number) => ReturnType<typeof rgb> | undefined } = {}) {
    const total = cols.reduce((s, c) => s + c.w, 0), scale = (W - 2 * M) / total;
    const xs: number[] = []; let x = M;
    for (const c of cols) { xs.push(x); x += c.w * scale; }
    const head = () => {
      this.ensure(40);
      this.page.drawRectangle({ x: M, y: this.y - 6, width: W - 2 * M, height: 20, color: BAND });
      cols.forEach((c, i) => this.text(c.title, c.align === "right" ? xs[i] + c.w * scale - 6 : xs[i] + 6, this.y, { size: 8, font: this.bold, color: MUTED, align: c.align }));
      this.y -= 22;
    };
    head();
    rows.forEach((r, ri) => {
      if (this.y - 18 < M + 30) { this.newPage(); head(); }
      r.forEach((v, i) => {
        const c = cols[i];
        this.text(v, c.align === "right" ? xs[i] + c.w * scale - 6 : xs[i] + 6, this.y, { size: 9, maxW: c.w * scale - 12, align: c.align, color: o.rowColor?.(ri) });
      });
      this.page.drawLine({ start: { x: M, y: this.y - 6 }, end: { x: W - M, y: this.y - 6 }, thickness: 0.5, color: LINE });
      this.y -= 18;
    });
    for (const f of o.foot ?? []) {
      this.ensure(20);
      f.forEach((v, i) => v && this.text(v, cols[i].align === "right" ? xs[i] + cols[i].w * scale - 6 : xs[i] + 6, this.y, { size: 10, font: this.bold, align: cols[i].align }));
      this.y -= 18;
    }
    this.y -= 8;
  }
  footer(note: string) {
    const pages = this.pdf.getPages();
    pages.forEach((p, i) => {
      this.page = p;
      this.text(note, M, 24, { size: 7.5, color: MUTED, maxW: W - 2 * M - 60 });
      this.text(`Página ${i + 1} de ${pages.length}`, W - M, 24, { size: 7.5, color: MUTED, align: "right" });
    });
  }
  bytes() { return this.pdf.save(); }
}

/** Remisión (dispatched) or order confirmation (not yet dispatched). */
export async function orderPdf(id: number, kind: "rem" | "ped", prices: boolean) {
  const o = await getOrder(id);
  if (!o || (kind === "rem" && !o.remisionNumber)) return null;
  return buildOrder(o, kind, prices);
}

async function buildOrder(o: OrderDetail, kind: "rem" | "ped", prices: boolean) {
  const c = o.customer;
  const title = kind === "rem" ? `Remisión ${remisionLabel(o.remisionNumber)}` : `Pedido ${orderLabel(o.id)}`;
  const d = await Doc.create(title);
  d.header(title, [
    kind === "rem" && o.dispatchedAt ? `Despachado ${dayTime(o.dispatchedAt)}` : `Fecha ${dayTime(o.createdAt)}`,
    [kind === "rem" ? orderLabel(o.id) : "", o.customerRef ? `OC ${o.customerRef}` : "", o.invoiceNumber ? `Factura ${o.invoiceNumber}` : ""].filter(Boolean).join(" · "),
  ].filter(Boolean));
  if (o.status === "cancelled") { d.text(kind === "rem" ? "REMISIÓN ANULADA" : "PEDIDO ANULADO", M, d.y, { size: 14, font: d.bold, color: RED }); d.y -= 24; }
  d.parties([
    { label: "Cliente", lines: [c.name, c.nit ? `NIT ${c.nit}` : "", [c.contact, c.phone].filter(Boolean).join(" · ")] },
    { label: "Entregar en", lines: [c.address ?? "—", c.city ?? ""] },
    { label: kind === "rem" ? "Despacho" : "Estado", lines: kind === "rem"
      ? [o.location.name, o.vehicle ? `Vehículo ${o.vehicle}` : "", o.driver ? `Conductor ${o.driver}` : ""]
      : [o.status === "confirmed" ? "Confirmado, por despachar" : o.status === "dispatched" ? `Despachado con ${remisionLabel(o.remisionNumber)}` : "Anulado", o.location.name] },
  ]);
  const cols: Col[] = [{ title: "#", w: 24 }, { title: "Código", w: 80 }, { title: "Descripción", w: prices ? 200 : 300 }, { title: "Cantidad", w: 60, align: "right" }, { title: "Unidad", w: 46 }];
  if (prices) cols.push({ title: "Precio", w: 70, align: "right" }, { title: "Subtotal", w: 80, align: "right" });
  const rows = o.lines.map((l, i) => {
    const r = [String(i + 1), l.sku, withMeters(l.name, l.qty, l.unit, l.metersPerRoll, l.metersAvg), qty(l.qty), unitShort(l.unit)];
    if (prices) r.push(money(l.unitPriceCents), money(Math.round(l.qty * l.unitPriceCents)));
    return r;
  });
  const units = o.lines.reduce((s, l) => s + l.qty, 0);
  const nLines = `${o.lines.length} ${o.lines.length === 1 ? "producto" : "productos"}`;
  d.table(cols, rows, { foot: prices ? [["", "", nLines, "", "", "Total", money(o.totalCents)]] : [["", "", nLines, qty(units), ""]] });
  if (prices) {
    const cond = c.creditDays === 0 ? "Contado" : `Crédito ${c.creditDays} días`;
    d.para(kind === "rem" && o.dueDate ? `Condición de pago: ${cond} · vence ${day(o.dueDate)}.` : `Condición de pago: ${cond}.`, M, W - 2 * M);
  }
  if (o.notes) { d.y -= 4; d.para(`Notas: ${o.notes}`, M, W - 2 * M); }
  if (prices && d.co.paymentInfo) { d.y -= 4; d.para(`Datos para pago: ${d.co.paymentInfo}`, M, W - 2 * M); }
  if (kind === "rem") {
    d.ensure(80); d.y -= 50;
    for (const [i, label] of ["Entregado por", "Recibido por (nombre, cédula y fecha)"].entries()) {
      const x = M + i * ((W - 2 * M) / 2 + 10), w = (W - 2 * M) / 2 - 20;
      d.page.drawLine({ start: { x, y: d.y }, end: { x: x + w, y: d.y }, thickness: 0.7, color: INK });
      d.text(label, x, d.y - 12, { size: 8.5, color: MUTED });
    }
  }
  d.footer(kind === "rem" ? d.co.docFooter : "Confirmación de pedido. Los precios y la disponibilidad se confirman al despachar.");
  return { bytes: await d.bytes(), name: `${kind === "rem" ? remisionLabel(o.remisionNumber) : orderLabel(o.id)}.pdf`, title };
}

/** Purchase order for the supplier: what to bring, to which warehouse, by when. */
export async function purchaseOrderPdf(id: number) {
  const po = await getPurchaseOrder(id);
  if (!po) return null;
  const title = `Orden de compra ${poLabel(po.id)}`;
  const d = await Doc.create(title);
  d.header(title, [`Fecha ${dayTime(po.createdAt)}`, po.expectedOn ? `Entregar a más tardar ${day(po.expectedOn)}` : ""].filter(Boolean));
  d.parties([
    { label: "Proveedor", lines: [po.supplier, po.supplierPhone ?? ""] },
    { label: "Entregar en", lines: [po.location] },
    { label: "Pide", lines: [d.co.name, d.co.idLine, d.co.contactLine] },
  ]);
  const cols: Col[] = [{ title: "#", w: 24 }, { title: "Código", w: 80 }, { title: "Descripción", w: 210 }, { title: "Cantidad", w: 60, align: "right" }, { title: "Und", w: 40 }, { title: "Costo", w: 50, align: "right" }, { title: "Subtotal", w: 60, align: "right" }];
  const rows = po.lines.map((l, i) => [String(i + 1), l.sku, l.name, qty(l.qtyOrdered), unitShort(l.unit), money(l.unitCostCents), money(Math.round(l.qtyOrdered * l.unitCostCents))]);
  const total = po.lines.reduce((t, l) => t + Math.round(l.qtyOrdered * l.unitCostCents), 0);
  d.table(cols, rows, { foot: [["", "", `${po.lines.length} ${po.lines.length === 1 ? "producto" : "productos"}`, "", "", "Total", money(total)]] });
  if (po.notes) { d.y -= 4; d.para(`Notas: ${po.notes}`, M, W - 2 * M); }
  d.footer("Por favor confirme disponibilidad, precio y fecha de entrega respondiendo a este mensaje.");
  return { bytes: await d.bytes(), name: `${poLabel(po.id)}.pdf`, title };
}

/** Quote for the customer: prices, the discount over list price and until when they hold. */
export async function quotePdf(id: number) {
  const q = await getQuote(id);
  if (!q) return null;
  const c = q.customer, title = `Cotización ${quoteLabel(q.id)}`;
  const d = await Doc.create(title);
  d.header(title, [`Fecha ${dayTime(q.createdAt)}`, `Válida hasta ${day(q.validUntil)}`]);
  if (q.view === "vencida") { d.text("COTIZACIÓN VENCIDA: pide una actualizada", M, d.y, { size: 12, font: d.bold, color: RED }); d.y -= 22; }
  if (q.status === "perdida") { d.text("COTIZACIÓN CERRADA", M, d.y, { size: 12, font: d.bold, color: RED }); d.y -= 22; }
  d.parties([
    { label: "Cliente", lines: [c.name, c.nit ? `NIT ${c.nit}` : "", [c.contact, c.phone].filter(Boolean).join(" · "), c.city ?? ""] },
    { label: "Asesor comercial", lines: q.seller ? [q.seller.name, q.seller.phone ?? ""] : [d.co.name] },
    { label: "Condiciones", lines: [c.creditDays === 0 ? "Contado" : `Crédito ${c.creditDays} días`, `Válida hasta ${day(q.validUntil)}`] },
  ]);
  const disc = q.lines.some((l) => l.listPriceCents > l.unitPriceCents);
  const cols: Col[] = [{ title: "#", w: 22 }, { title: "Código", w: 76 }, { title: "Descripción", w: disc ? 170 : 220 }, { title: "Cant.", w: 50, align: "right" }, { title: "Und", w: 34 }];
  if (disc) cols.push({ title: "Precio lista", w: 66, align: "right" }, { title: "Dcto", w: 40, align: "right" });
  cols.push({ title: "Su precio", w: 66, align: "right" }, { title: "Subtotal", w: 76, align: "right" });
  const rows = q.lines.map((l, i) => {
    const r = [String(i + 1), l.sku, withMeters(l.name, l.qty, l.unit, l.metersPerRoll, l.metersAvg), qty(l.qty), unitShort(l.unit)];
    if (disc) r.push(l.listPriceCents > l.unitPriceCents ? money(l.listPriceCents) : "", l.listPriceCents > l.unitPriceCents ? `${Math.round((1 - l.unitPriceCents / l.listPriceCents) * 100)}%` : "");
    r.push(money(l.unitPriceCents), money(Math.round(l.qty * l.unitPriceCents)));
    return r;
  });
  const list = q.lines.reduce((s, l) => s + Math.round(l.qty * Math.max(l.listPriceCents, l.unitPriceCents)), 0);
  const foot = cols.map(() => "");
  foot[2] = `${q.lines.length} ${q.lines.length === 1 ? "producto" : "productos"}`; foot[cols.length - 2] = "Total"; foot[cols.length - 1] = money(q.totalCents);
  d.table(cols, rows, { foot: [foot] });
  if (list > q.totalCents) { d.para(`Ahorro frente a precio de lista: ${money(list - q.totalCents)}.`, M, W - 2 * M, { font: d.bold, color: GOLD }); d.y -= 2; }
  if (q.notes) { d.y -= 4; d.para(`Notas: ${q.notes}`, M, W - 2 * M); }
  if (d.co.paymentInfo) { d.y -= 4; d.para(`Datos para pago: ${d.co.paymentInfo}`, M, W - 2 * M); }
  d.footer(`Precios válidos hasta ${day(q.validUntil)}. La disponibilidad se confirma al hacer el pedido.`);
  return { bytes: await d.bytes(), name: `${quoteLabel(q.id)}.pdf`, title };
}

/** Account statement: what the customer owes, document by document, and recent payments. */
export async function statementPdf(customerId: number) {
  const [c] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!c) return null;
  const [open, pays, sums] = await Promise.all([openReceivables(customerId), listPayments({ customerId, from: daysAgoISO(89), limit: 30 }), customerSummaries()]);
  const s = sums.get(customerId);
  const total = open.reduce((t, r) => t + r.balance, 0), overdue = open.filter((r) => r.days_overdue > 0).reduce((t, r) => t + r.balance, 0);
  const title = "Estado de cuenta";
  const d = await Doc.create(`${title} · ${c.name}`);
  d.header(title, [`Corte ${day(todayISO())}`], { label: "SALDO PENDIENTE", value: money(total), color: overdue > 0 ? RED : INK });
  d.parties([
    { label: "Cliente", lines: [c.name, c.nit ? `NIT ${c.nit}` : "", c.city ?? ""] },
    { label: "Condición", lines: [c.creditDays === 0 ? "Contado" : `Crédito ${c.creditDays} días`, overdue > 0 ? `Vencido: ${money(overdue)}` : "Nada vencido", s?.credit ? `Saldo a favor: ${money(s.credit)}` : ""] },
  ]);
  d.text("Documentos pendientes", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
  if (open.length === 0) { d.para("No tiene saldos pendientes. ¡Gracias por estar al día!", M, W - 2 * M, { color: MUTED }); d.y -= 6; }
  else {
    d.table(
      [{ title: "Documento", w: 110 }, { title: "Fecha", w: 80 }, { title: "Vence", w: 80 }, { title: "Valor", w: 85, align: "right" }, { title: "Abonado", w: 80, align: "right" }, { title: "Saldo", w: 85, align: "right" }, { title: "Estado", w: 90 }],
      open.map((r) => [
        remisionLabel(r.remision_number) + (r.invoice_number ? ` · FE ${r.invoice_number}` : ""), dshort(r.dispatched_at), dshort(r.due_date),
        money(r.total), r.paid ? money(r.paid) : "—", money(r.balance), r.days_overdue > 0 ? `Vencida ${r.days_overdue} d` : "Al día",
      ]),
      { foot: [["Total", "", "", "", "", money(total), ""]], rowColor: (i) => (open[i].days_overdue > 0 ? RED : undefined) },
    );
  }
  const valid = pays.filter((p) => !p.voidedAt);
  d.text("Pagos recibidos (últimos 90 días)", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
  if (valid.length === 0) { d.para("Sin pagos en este periodo.", M, W - 2 * M, { color: MUTED }); }
  else d.table([{ title: "Fecha", w: 90 }, { title: "Valor", w: 100, align: "right" }, { title: "Medio", w: 100 }, { title: "Referencia", w: 220 }],
    valid.map((p) => [dshort(p.receivedOn), money(p.amountCents), PAYMENT_METHOD_LABEL[p.method], p.reference ?? ""]));
  if (d.co.paymentInfo) { d.y -= 6; d.para(`Datos para pago: ${d.co.paymentInfo}`, M, W - 2 * M); }
  d.footer("Si ya realizó un pago que no aparece aquí, por favor envíenos el comprobante.");
  return { bytes: await d.bytes(), name: `Estado de cuenta ${c.name}.pdf`.replace(/[\\/:*?"<>|]/g, ""), title };
}

/* ───────────── Monthly report for the owner ───────────── */

const pctTxt = (cur: number, prev: number) => {
  if (prev <= 0) return cur > 0 ? "nuevo" : "—";
  const p = Math.round(((cur - prev) / prev) * 100);
  return `${p > 0 ? "+" : ""}${p}%`;
};
const GREEN = rgb(0.18, 0.42, 0.33);

/** The month in numbers: sales against last month and last year, the 12-month trend, best customers and products, sellers, receivables and inventory. */
export async function monthReportPdf(ym: string) {
  const r = await monthReport(ym);
  const title = `Informe de ${r.name}`;
  const d = await Doc.create(title);
  d.header("Informe del mes", [r.name[0].toUpperCase() + r.name.slice(1), r.partial ? "Mes en curso (parcial)" : `Generado ${dayTime(new Date())}`]);

  // Key numbers
  const kpis = [
    { label: "VENTAS DESPACHADAS", value: money(r.cur.sales), note: `${pctTxt(r.cur.sales, r.prev.sales)} vs ${r.prevName.split(" ")[0]}` },
    { label: "COBRADO", value: money(r.cur.collected), note: `${pctTxt(r.cur.collected, r.prev.collected)} vs mes anterior` },
    { label: "MARGEN BRUTO", value: r.cur.marginPct == null ? "—" : `${r.cur.marginPct.toFixed(1)}%`, note: r.cur.revenue ? `${money(r.cur.revenue - r.cur.cogs)} de utilidad bruta` : "Sin ventas" },
    { label: "PEDIDOS · CLIENTES", value: `${r.cur.orders} · ${r.cur.customers}`, note: r.cur.orders ? `Ticket promedio ${money(r.cur.sales / r.cur.orders)}` : "" },
  ];
  const bw = (W - 2 * M - 3 * 10) / 4, top = d.y;
  kpis.forEach((k, i) => {
    const x = M + i * (bw + 10);
    d.page.drawRectangle({ x, y: top - 58, width: bw, height: 64, color: BAND });
    d.page.drawRectangle({ x, y: top - 58, width: 2.5, height: 64, color: GOLD });
    d.text(k.label, x + 10, top - 8, { size: 7, font: d.bold, color: MUTED, maxW: bw - 16 });
    d.text(k.value, x + 10, top - 28, { size: 14, font: d.bold, maxW: bw - 16 });
    d.text(k.note, x + 10, top - 46, { size: 7, color: MUTED, maxW: bw - 16 });
  });
  d.y = top - 80;

  // 12-month trend: bars for sales, the month of the report in gold
  d.text("Ventas de los últimos 12 meses", M, d.y, { size: 11, font: d.bold }); d.y -= 14;
  const chartH = 110, chartW = W - 2 * M, base = d.y - chartH;
  const max = Math.max(1, ...r.trend.map((t) => t.revenue));
  const slot = chartW / r.trend.length, barW = slot * 0.62;
  d.page.drawLine({ start: { x: M, y: base }, end: { x: W - M, y: base }, thickness: 0.6, color: LINE });
  r.trend.forEach((t, i) => {
    const h = (t.revenue / max) * (chartH - 22), x = M + i * slot + (slot - barW) / 2;
    if (h > 0) d.page.drawRectangle({ x, y: base, width: barW, height: h, color: t.ym === r.ym ? GOLD : rgb(0.8, 0.74, 0.64) });
    const label = new Intl.DateTimeFormat("es-CO", { month: "short", timeZone: "UTC" }).format(new Date(t.ym + "-01T00:00:00Z")).replace(".", "");
    d.text(label, x + barW / 2 - d.reg.widthOfTextAtSize(label, 7) / 2, base - 10, { size: 7, color: MUTED });
    if (t.revenue > 0) {
      const pesos = t.revenue / 100;
      const v = pesos >= 1e7 ? `${Math.round(pesos / 1e6)}M` : pesos >= 1e6 ? `${(pesos / 1e6).toFixed(1).replace(".", ",")}M` : `${Math.round(pesos / 1e3)}k`;
      d.text(v, x + barW / 2 - d.reg.widthOfTextAtSize(v, 6.5) / 2, base + h + 3, { size: 6.5, color: MUTED });
    }
  });
  d.y = base - 28;
  d.para("Ventas según lo despachado (precio de venta de cada salida). El mes del informe va resaltado.", M, W - 2 * M, { size: 7.5, color: MUTED });
  d.y -= 8;

  // Best customers and products
  d.ensure(90); d.text("Mejores clientes", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
  if (!r.top.customers.length) { d.para("Sin despachos este mes.", M, W - 2 * M, { color: MUTED }); d.y -= 6; }
  else d.table([{ title: "#", w: 24 }, { title: "Cliente", w: 300 }, { title: "Pedidos", w: 70, align: "right" }, { title: "Ventas", w: 110, align: "right" }, { title: "% del mes", w: 70, align: "right" }],
    r.top.customers.map((c, i) => [String(i + 1), c.name, String(c.orders), money(c.total), r.cur.sales ? `${Math.round((c.total / r.cur.sales) * 100)}%` : ""]));

  d.ensure(90); d.text("Productos que más vendieron", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
  if (!r.margins.length) { d.para("Sin ventas este mes.", M, W - 2 * M, { color: MUTED }); d.y -= 6; }
  else d.table([{ title: "#", w: 24 }, { title: "Producto", w: 250 }, { title: "Unidades", w: 70, align: "right" }, { title: "Ventas", w: 100, align: "right" }, { title: "Margen", w: 80, align: "right" }],
    r.margins.map((p, i) => [String(i + 1), p.name, `${qty(Math.round(p.units))} ${unitShort(p.unit)}`, money(p.revenue), p.pct == null ? "—" : `${(p.pct * 100).toFixed(0)}%`]));
  if (r.worstMargins.length && r.worstMargins[0].pct != null && r.worstMargins[0].pct < 0.15) {
    d.para(`Ojo con el margen: ${r.worstMargins.filter((p) => (p.pct ?? 1) < 0.15).map((p) => `${p.name} (${((p.pct ?? 0) * 100).toFixed(0)}%)`).join(", ")}.`, M, W - 2 * M, { size: 8.5, color: RED });
    d.y -= 6;
  }

  if (r.sellers.length > 1 || (r.sellers[0] && r.sellers[0].name !== "Sin vendedor")) {
    d.ensure(90); d.text("Ventas por vendedor", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
    d.table([{ title: "Vendedor", w: 250 }, { title: "Pedidos", w: 70, align: "right" }, { title: "Clientes", w: 70, align: "right" }, { title: "Ventas", w: 110, align: "right" }],
      r.sellers.map((s) => [s.name, String(s.orders), String(s.customers), money(s.total)]));
  }

  // Money owed to the company, today
  d.ensure(150);
  d.text("Cartera hoy", M, d.y, { size: 11, font: d.bold });
  d.text(`Total ${money(r.receivables.total)} · vencido ${money(r.receivables.overdue)}`, W - M, d.y, { size: 9, font: d.bold, align: "right", color: r.receivables.overdue > 0 ? RED : INK });
  d.y -= 16;
  d.table([{ title: "Antigüedad", w: 200 }, { title: "Remisiones", w: 100, align: "right" }, { title: "Saldo", w: 140, align: "right" }],
    r.receivables.buckets.map((b) => [b.label, String(b.count), money(b.amount)]), { rowColor: (i) => (i >= 3 && r.receivables.buckets[i].amount > 0 ? RED : undefined) });

  // Inventory
  d.ensure(120);
  d.text("Inventario hoy", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
  const h = r.health;
  d.parties([
    { label: "Valor a costo", lines: [money(h.stockValue), h.daysOfStock != null ? `Alcanza para ~${h.daysOfStock} días` : ""] },
    { label: "Rotación", lines: [h.turnover != null ? `${h.turnover.toFixed(1)} veces al año` : "—", "Al ritmo de los últimos 90 días"] },
    { label: `Sin venta en ${h.deadDays} días`, lines: [money(h.deadValue), `${h.deadCount} productos quietos`] },
  ]);

  if (r.risk.length) {
    d.ensure(90); d.text("Productos que se pueden agotar", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
    d.table([{ title: "Producto", w: 260 }, { title: "Disponible", w: 90, align: "right" }, { title: "Venta diaria", w: 90, align: "right" }, { title: "Venta en riesgo", w: 110, align: "right" }],
      r.risk.map((p) => [p.name, `${qty(p.available)} ${unitShort(p.unit)}`, qty(Math.round(p.daily * 10) / 10), money(p.atRisk)]));
  }
  if (r.quiet.length) {
    d.ensure(90); d.text("Clientes que dejaron de comprar", M, d.y, { size: 11, font: d.bold }); d.y -= 16;
    d.table([{ title: "Cliente", w: 240 }, { title: "Última compra", w: 100 }, { title: "Suele comprar cada", w: 110, align: "right" }, { title: "Compra promedio", w: 100, align: "right" }],
      r.quiet.map((c) => [c.name, `hace ${c.since} días`, `${c.gap} días`, money(c.avg)]));
  }
  d.ensure(30);
  d.para(`Comparado con ${r.prevName}: ventas ${money(r.prev.sales)} (${pctTxt(r.cur.sales, r.prev.sales)}), cobrado ${money(r.prev.collected)}. Hace un año (${r.lyName}): ventas ${money(r.ly.sales)}${r.ly.sales > 0 ? ` (${pctTxt(r.cur.sales, r.ly.sales)})` : ""}.`, M, W - 2 * M, { size: 8.5, color: GREEN });
  d.footer(`${d.co.name} · Informe del mes preparado por Sofía con los datos del sistema.`);
  return { bytes: await d.bytes(), name: `Informe ${r.name}.pdf`, title };
}

/** "Lo que Sofía hizo por ti": the month in work saved, with the minutes used for each kind of work in plain sight. */
export async function valueReportPdf(ym: string) {
  const r = await valueReport(ym);
  const title = `Lo que Sofía hizo en ${r.name}`;
  const d = await Doc.create(title);
  d.header("Lo que Sofía hizo por ti", [r.name[0].toUpperCase() + r.name.slice(1), r.partial ? "Mes en curso (hasta hoy)" : `Generado ${dayTime(new Date())}`]);
  const h1 = (t: string) => d.text(t, M, d.y, { size: 11, font: d.bold });
  const nf = (n: number, dec = 0) => n.toLocaleString("es-CO", { maximumFractionDigits: dec });

  const kpis = [
    { label: "HORAS AHORRADAS", value: nf(r.hours, 1), note: r.prev.hours ? `${r.prevName.split(" ")[0]}: ${nf(r.prev.hours, 1)} h` : "Estimación conservadora" },
    { label: "VALOR DE ESE TIEMPO", value: r.hourValue ? money(r.value * 100) : "—", note: r.hourValue ? `a ${money(r.hourValue * 100)} la hora` : "Configura el valor de la hora" },
    { label: "MENSAJES ATENDIDOS", value: nf(r.msgs), note: `${r.people} ${r.people === 1 ? "persona" : "personas"} del equipo` },
    { label: "FUERA DE HORARIO", value: nf(r.afterHours), note: "noches, madrugadas y domingos" },
  ];
  const bw = (W - 2 * M - 3 * 10) / 4, top = d.y;
  kpis.forEach((k, i) => {
    const x = M + i * (bw + 10);
    d.page.drawRectangle({ x, y: top - 58, width: bw, height: 64, color: BAND });
    d.page.drawRectangle({ x, y: top - 58, width: 2.5, height: 64, color: GOLD });
    d.text(k.label, x + 10, top - 8, { size: 7, font: d.bold, color: MUTED, maxW: bw - 16 });
    d.text(k.value, x + 10, top - 28, { size: 14, font: d.bold, maxW: bw - 16 });
    d.text(k.note, x + 10, top - 46, { size: 7, color: MUTED, maxW: bw - 16 });
  });
  d.y = top - 80;
  d.para(valueHeadline(r, money), M, W - 2 * M, { size: 10.5, font: d.bold, color: r.ratio && r.ratio >= 1 ? GREEN : INK });
  d.y -= 4;
  if (r.fee > 0) { d.para(`Mensualidad de Sofía: ${money(r.fee * 100)}. Trabaja todos los días, a cualquier hora${r.avgSec != null ? `, y responde en ${nf(r.avgSec, 1)} segundos en promedio` : ""}.`, M, W - 2 * M, { size: 8.5, color: MUTED }); d.y -= 6; }

  if (r.human) {
    d.ensure(190); h1("Sofía vs. contratar a una persona"); d.y -= 6;
    d.para(humanLine(r, money), M, W - 2 * M, { size: 9 }); d.y -= 8;
    d.table([{ title: "", w: 160 }, { title: "Sofía", w: 168 }, { title: "Asistente de oficina", w: 200 }], humanRows(r, money));
  }

  d.ensure(120); h1("Qué hizo y cuánto tiempo ahorró"); d.y -= 16;
  d.table([{ title: "Trabajo", w: 190 }, { title: "Cantidad", w: 60, align: "right" }, { title: "Min. c/u", w: 55, align: "right" }, { title: "Horas", w: 55, align: "right" }, { title: "Lo que habría tocado hacer", w: 168 }],
    r.work.filter((w) => w.count > 0).map((w) => [w.label, nf(w.count), nf(w.min, 1), nf(w.hours, 1), w.how]),
    { foot: [["Total", "", "", nf(r.hours, 1), r.hourValue ? `≈ ${money(r.value * 100)}` : ""]] });

  if (r.changes.length) {
    d.ensure(90); h1("Cambios que dejó registrados"); d.y -= 16;
    d.table([{ title: "Qué", w: 300 }, { title: "Cantidad", w: 80, align: "right" }], r.changes.map((c) => [c.label, nf(c.n)]));
  }
  if (r.queries.length) {
    d.ensure(90); h1("Lo que más le preguntaron"); d.y -= 16;
    d.table([{ title: "Tema", w: 300 }, { title: "Consultas", w: 80, align: "right" }], r.queries.slice(0, 8).map((q) => [q.label, nf(q.n)]));
  }
  if (r.cobroMsgs) {
    d.ensure(70); h1("Cobros"); d.y -= 16;
    d.para(`Preparó ${nf(r.cobroMsgs)} mensajes de cobro para ${nf(r.remindedCustomers)} clientes. ${r.payers ? `${nf(r.payers)} de ellos pagaron en los 15 días siguientes: ${money(r.collectedAfter)}.` : "Ninguno ha pagado todavía en los 15 días siguientes."} No todo ese pago se debe al mensaje, pero ayuda a que nadie se quede sin cobrar.`, M, W - 2 * M, { size: 9 });
    d.y -= 6;
  }
  if (r.team.length) {
    d.ensure(90); h1("Quién la usó"); d.y -= 16;
    d.table([{ title: "Persona", w: 260 }, { title: "Mensajes", w: 80, align: "right" }, { title: "Cambios", w: 80, align: "right" }], r.team.map((p) => [p.name, nf(p.msgs), nf(p.changes)]));
  }
  d.ensure(60);
  d.para(`Cómo se calcula: cada cosa que hizo Sofía se cuenta en su registro (solo conversaciones reales por WhatsApp, nunca pruebas) y se multiplica por los minutos que le tomaría a una persona, con números bajos a propósito. ${r.busiest ? `El día con más trabajo fue el ${r.busiest.day} (${r.busiest.n} mensajes).` : ""}`, M, W - 2 * M, { size: 7.5, color: MUTED });
  d.footer(`${d.co.name} · Informe preparado por Sofía con los datos del sistema.`);
  return { bytes: await d.bytes(), name: `Lo que Sofia hizo en ${r.name}.pdf`, title };
}
