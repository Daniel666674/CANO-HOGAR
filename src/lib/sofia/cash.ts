// Cash for the next weeks: today's bank balance (given by the owner, in Configuración or by telling Sofía) plus what
// customers should pay by due date, minus supplier payments and purchase orders. A week that ends under the minimum
// goes into the owner's morning list as a warning.
import { cashFlow } from "@/lib/home";
import { money, todayISO } from "@/lib/format";
import { getAllSettings, saveSettings, type Settings } from "@/lib/settings";
import { ToolError, isAdmin, obj, str, num, type ToolDef } from "@/lib/sofia/toolkit";

export interface CashWeekLine { label: string; from: string; to: string; inflow: number; outflow: number; end: number }

const daysAgo = (d: string) => Math.round((Date.parse(todayISO()) - Date.parse(d)) / 864e5);

/** The projection. Overdue supplier payments count as due this week; overdue customer debt is not counted (it is not sure). */
export async function projection(s: Settings) {
  const f = await cashFlow();
  const known = !!s.cash_balance_on;
  let bal = Math.round(Number(s.cash_balance) * 100);
  const weeks: CashWeekLine[] = f.weeks.map((w, i) => {
    const out = w.outflow + (i === 0 ? f.overdueOut : 0);
    bal += w.inflow - out;
    return { label: w.label, from: w.from, to: w.to, inflow: w.inflow, outflow: out, end: bal };
  });
  return { known, start: Math.round(Number(s.cash_balance) * 100), on: s.cash_balance_on, weeks, flow: f };
}

/** Lines for the morning list when a week ends under the minimum. Empty without a bank balance. */
export async function cashWarning(s?: Settings): Promise<string[]> {
  s ??= await getAllSettings();
  if (!s.cash_balance_on) return [];
  const p = await projection(s);
  const floor = Math.round(Number(s.cash_min) * 100);
  const bad = p.weeks.find((w) => w.end < floor);
  const stale = daysAgo(s.cash_balance_on) > 7 ? ` (con el saldo del ${s.cash_balance_on}; dime el de hoy para afinarlo)` : "";
  if (!bad) return [];
  return [`💰 *Caja*: ${bad.label.toLowerCase()} (hasta el ${bad.to}) la caja quedaría en *${money(bad.end)}*${floor ? `, por debajo del mínimo de ${money(floor)}` : ""}. Salen ${money(bad.outflow)} y entran ${money(bad.inflow)}${p.flow.overdueIn > 0 ? `; además hay ${money(p.flow.overdueIn)} de cartera vencida por cobrar` : ""}${stale}. Pregúntame «flujo de caja» para ver el detalle.`];
}

export const CASH_TOOLS: ToolDef[] = [
  {
    name: "flujo_caja",
    description: "Flujo de caja de las próximas 4 semanas (solo administradores): saldo en bancos de partida, lo que deberían pagar los clientes según el vencimiento de sus remisiones, los pagos a proveedores de importación y las órdenes de compra, y con cuánto termina cada semana. También la cartera vencida y los pagos vencidos. Para «¿cómo vamos de caja?», «¿alcanza la plata?», «¿puedo pagarle a X?».",
    schema: obj({}, []),
    allowed: isAdmin,
    async run(_i, { user }) {
      if (!isAdmin(user)) throw new ToolError("La caja es solo para administradores.");
      const s = await getAllSettings();
      const p = await projection(s);
      return {
        saldo_bancos: p.known ? money(p.start) : "sin registrar: pídele el saldo de hoy y guárdalo con actualizar_saldo_bancos",
        saldo_del: p.on || undefined,
        semanas: p.weeks.map((w) => ({ semana: `${w.label} (${w.from} a ${w.to})`, entra: money(w.inflow), sale: money(w.outflow), ...(p.known ? { termina_con: money(w.end) } : {}) })),
        cartera_vencida_por_cobrar: money(p.flow.overdueIn),
        pagos_vencidos_a_proveedores: money(p.flow.overdueOut),
        ordenes_de_compra_por_pagar: money(p.flow.poValue),
        despues_de_4_semanas_entra: money(p.flow.laterIn),
        ...(p.flow.undatedOut ? { pagos_sin_fecha: money(p.flow.undatedOut) } : {}),
        ...(p.flow.missingFx ? { pagos_en_dolares_sin_trm: p.flow.missingFx } : {}),
        minimo_de_caja: Number(s.cash_min) ? money(Math.round(Number(s.cash_min) * 100)) : undefined,
        nota: "Los pagos vencidos a proveedores se cuentan en esta semana; la cartera vencida no se cuenta porque no es segura.",
      };
    },
  },
  {
    name: "actualizar_saldo_bancos",
    description: "Guarda el saldo total en bancos de hoy (sumando las cuentas) que dice un administrador, para calcular la caja. Se guarda de una vez (sin «¿Confirmo?») y queda en el historial de Configuración. Si dicen el saldo de cada cuenta, súmalas.",
    schema: obj({ saldo: num("Saldo total en pesos, ej. 85000000"), fecha: str("AAAA-MM-DD; vacío = hoy") }, ["saldo"]),
    allowed: isAdmin,
    async run(i, { user, dryRun }) {
      if (!isAdmin(user)) throw new ToolError("El saldo de bancos es solo para administradores.");
      const v = Math.round(Number(i.saldo));
      if (!Number.isFinite(v) || v < 0) throw new ToolError("El saldo debe ser un número en pesos, cero o mayor.");
      const on = String(i.fecha ?? "").trim() || todayISO();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > todayISO()) throw new ToolError("La fecha va como AAAA-MM-DD y no puede ser futura.");
      if (!dryRun) await saveSettings({ cash_balance: v, cash_balance_on: on }, user.id);
      const s = await getAllSettings();
      const p = await projection({ ...s, cash_balance: v, cash_balance_on: on });
      const low = p.weeks.find((w) => w.end < Math.round(Number(s.cash_min) * 100));
      return { guardado: !dryRun, saldo: money(v * 100), fecha: on, cierre_4_semanas: money(p.weeks[3].end), ...(low ? { alerta: `${low.label} terminaría en ${money(low.end)}` } : {}) };
    },
  },
];
