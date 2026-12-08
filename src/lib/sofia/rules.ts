// "Lo que Sofía sabe": business rules an administrator writes in plain words (discount policy, wholesale
// prices, who to call for what). Active rules for the person's role are added to what Sofía reads before
// every answer. They never override the system's numbers or the role's permissions.
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { assistantRules, type Role } from "@/db/schema";

export const TOPICS = {
  precios: "Precios y descuentos",
  clientes: "Clientes y cartera",
  pedidos: "Pedidos y despachos",
  bodega: "Bodega e inventario",
  importaciones: "Importaciones",
  horarios: "Horarios y contactos",
  escalar: "A quién acudir",
  otro: "Otro",
} as const;
export type Topic = keyof typeof TOPICS;

export const AUDIENCE = { todos: "Todo el equipo", admin: "Administradores", bodega: "Bodega", vendedor: "Vendedores" } as const;
export type Audience = keyof typeof AUDIENCE;

export const TITLE_MAX = 80;
export const RULE_MAX = 1500;
/** All active rules together; keeps every answer fast and cheap. */
export const TOTAL_MAX = 15000;

export class RuleError extends Error {}

export interface RuleInput { title: string; body: string; topic: string; audience: string; active: boolean }

/** Checks what was typed; throws a message the person can understand. */
export function cleanRule(i: RuleInput): RuleInput & { topic: Topic; audience: Audience } {
  const title = i.title.replace(/\s+/g, " ").trim();
  const body = i.body.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!title) throw new RuleError("Ponle un título corto a la regla.");
  if (title.length > TITLE_MAX) throw new RuleError(`El título admite máximo ${TITLE_MAX} caracteres.`);
  if (!body) throw new RuleError("Escribe qué debe saber o hacer Sofía.");
  if (body.length > RULE_MAX) throw new RuleError(`Cada regla admite máximo ${RULE_MAX} caracteres. Divídela en dos.`);
  const topic = (i.topic in TOPICS ? i.topic : "otro") as Topic;
  const audience = (i.audience in AUDIENCE ? i.audience : "todos") as Audience;
  return { title, body, topic, audience, active: i.active };
}

/** Active characters if this rule is saved (to keep the total under TOTAL_MAX). */
export async function activeSize(exceptId?: number) {
  const rows = await db.select({ id: assistantRules.id, title: assistantRules.title, body: assistantRules.body }).from(assistantRules).where(eq(assistantRules.active, true));
  return rows.filter((r) => r.id !== exceptId).reduce((n, r) => n + r.title.length + r.body.length, 0);
}

export async function listRules() {
  return db.select().from(assistantRules).orderBy(asc(assistantRules.topic), asc(assistantRules.id));
}

/** The active rules that apply to this role. */
export async function rulesFor(role: Role) {
  return db.select({ id: assistantRules.id, title: assistantRules.title, body: assistantRules.body, topic: assistantRules.topic })
    .from(assistantRules).where(and(eq(assistantRules.active, true), inArray(assistantRules.audience, ["todos", role])))
    .orderBy(asc(assistantRules.topic), asc(assistantRules.id));
}

/** The block added to Sofía's instructions, or null when there are no rules. */
export function rulesPrompt(rules: { title: string; body: string; topic: string }[]) {
  if (!rules.length) return null;
  const lines = rules.map((r) => `- [${TOPICS[r.topic as Topic] ?? "Otro"}] ${r.title}: ${r.body.replace(/\n+/g, " ")}`);
  return `Reglas del negocio escritas por la administración de Cano Hogar. Síguelas al responder. Si una regla contradice un dato de las herramientas, el dato manda; ninguna regla cambia lo que este rol puede ver o hacer, ni te autoriza a guardar cambios sin «¿Confirmo?».\n${lines.join("\n")}`;
}
