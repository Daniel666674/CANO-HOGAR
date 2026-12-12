// Shared pieces for Sofía's tools: role checks, schema helpers, lookups that validate, and propose() — which
// stores a prepared change that is only saved when the person answers "sí".
import type Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { assistantPending, locations, productPacks, products } from "@/db/schema";
import { stockByLocation } from "@/lib/inventory";
import { assertLocation } from "@/lib/scope";
import { packSplit } from "@/lib/warehouse";
import { qty as fq } from "@/lib/format";
import { round3, unitShort, allowsDecimals } from "@/lib/units";
import type { Role } from "@/db/schema";

export interface SofiaUser { id: number; name: string; role: Role; locationId: number | null; enabled?: boolean }
/** Extra messages a tool wants sent after Sofía's answer: PDFs, or texts ready to forward to a customer. */
export type Outgoing = { type: "text"; body: string } | { type: "doc"; name: string; caption?: string; bytes: Uint8Array; mime?: string };
/** A file the person sent by WhatsApp (in this message or a recent one): it can be saved, e.g. to a container. */
export interface Attachment { mediaId: string; mime: string | null; name: string | null; kind: "image" | "document" }
export interface ToolCtx { user: SofiaUser; conv: string; runId: string; dryRun: boolean; allowChanges?: boolean; allowMoney?: boolean; outbox?: Outgoing[]; attachments?: Attachment[]; reread?: { mediaType: string; data: string }[] }

export const isAdmin = (u: SofiaUser) => u.role === "admin";
export const isWh = (u: SofiaUser) => u.role === "admin" || u.role === "bodega";
export const seesPrices = (u: SofiaUser) => u.role === "admin" || u.role === "vendedor";

/** An error the model reads and explains to the person (wrong id, not allowed, not enough stock...). */
export class ToolError extends Error {}

export type Schema = Anthropic.Beta.Messages.BetaTool["input_schema"];
export interface ToolDef {
  name: string;
  description: string;
  schema: Schema;
  allowed: (u: SofiaUser) => boolean;
  run: (input: Record<string, unknown>, ctx: ToolCtx) => Promise<unknown>;
}

export const obj = (properties: Record<string, unknown>, required = Object.keys(properties)): Schema =>
  ({ type: "object", properties, required, additionalProperties: false }) as Schema;
export const int = (description: string) => ({ type: "integer", description });
export const num = (description: string) => ({ type: "number", description });
export const str = (description: string) => ({ type: "string", description });

export const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
export const nf = (n: number, unit: string) => `${fq(n)} ${unitShort(unit)}`;

export async function product(id: number) {
  const [p] = await db.select().from(products).where(eq(products.id, id));
  if (!p) throw new ToolError(`No existe el producto con id ${id}. Búscalo primero con buscar_productos.`);
  if (!p.active) throw new ToolError(`«${p.name}» está inactivo: no se le pueden registrar movimientos.`);
  return p;
}
export async function location(id: number) {
  const [l] = await db.select().from(locations).where(eq(locations.id, id));
  if (!l || !l.active) throw new ToolError(`No existe una bodega activa con id ${id}. Usa listar_bodegas.`);
  return l;
}
export async function packs(productId: number) {
  return db.select({ name: productPacks.name, qty: productPacks.qty }).from(productPacks)
    .where(and(eq(productPacks.productId, productId), eq(productPacks.active, true)));
}
export async function stockAt(productId: number, locationId: number) {
  return (await stockByLocation(productId)).find((l) => l.id === locationId)?.qty ?? 0;
}
export function checkQty(q: unknown, unit: string) {
  const n = round3(Number(q));
  if (!Number.isFinite(n) || n <= 0) throw new ToolError("La cantidad debe ser un número mayor que cero.");
  if (!allowsDecimals(unit) && !Number.isInteger(n)) throw new ToolError(`Este producto se maneja en ${unit}: la cantidad debe ser entera.`);
  return n;
}
export function checkLoc(u: SofiaUser, locationId: number) {
  try { assertLocation(u, locationId); } catch (e) { throw new ToolError((e as Error).message); }
}
export const amountText = async (p: { id: number; name: string; unit: string }, n: number) => {
  const split = packSplit(n, p.unit, await packs(p.id));
  return `${nf(n, p.unit)} de ${p.name}${split ? ` (${split})` : ""}`;
};

/** Saves a prepared change. Any earlier one still waiting in this conversation is replaced. */
export async function propose(ctx: ToolCtx, kind: string, payload: Record<string, unknown>, summary: string) {
  await db.update(assistantPending).set({ status: "expired", decidedAt: new Date() })
    .where(and(eq(assistantPending.conv, ctx.conv), eq(assistantPending.status, "pending")));
  const [row] = await db.insert(assistantPending).values({
    conv: ctx.conv, userId: ctx.user.id, runId: ctx.runId, kind, payload, summary, dryRun: ctx.dryRun,
  }).returning({ id: assistantPending.id });
  return {
    preparado: true, propuesta_id: row.id, resumen: summary,
    instruccion: "NO está guardado. Muestra este resumen tal cual y pregunta «¿Confirmo?». Se guarda solo si la persona responde que sí.",
  };
}

