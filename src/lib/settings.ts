// Every rule and piece of company information an administrator can change from Configuración.
// One list (DEFS) says what each setting is, its default and its limits; values live in app_settings
// as text and every change is written to setting_changes (who, when, from what to what).
import { cache } from "react";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, settingChanges, users } from "@/db/schema";

export const GROUPS = {
  empresa: { title: "Empresa", sub: "Datos que aparecen en remisiones, pedidos, estados de cuenta y mensajes a clientes." },
  ventas: { title: "Ventas y cartera", sub: "Valores por defecto para clientes nuevos y cuándo la cartera se vuelve urgente." },
  inventario: { title: "Inventario y compras", sub: "Aprobaciones, reconteos y cuánto stock mantener." },
  seguridad: { title: "Seguridad", sub: "Cómo entra la gente y cuánto dura una sesión." },
  sofia: { title: "Sofía", sub: "Cómo trabaja la asistente por WhatsApp." },
  sofia_avisos: { title: "Avisos de Sofía", sub: "El resumen de la mañana y los avisos urgentes que Sofía envía por WhatsApp." },
  sofia_piloto: { title: "Piloto automático de Sofía", sub: "Lo que Sofía hace sola cada mañana, la revisión de la noche y la caja. Solo le llega a quien tenga «Piloto» en Sofía → Avisos." },
  vendedores: { title: "Cotizaciones, comisiones y seguimiento", sub: "Cuánto dura una cotización, cómo se calcula la comisión de los vendedores y cuándo un cliente se considera dormido." },
  camaras: { title: "Cámaras", sub: "Horario de la bodega, alertas de noche y cuánto se guardan las fotos. El video queda en el computador de la oficina." },
  tienda: { title: "Tienda en línea para clientes", sub: "El catálogo con precios de cada cliente, donde hacen pedidos y ven su cuenta a cualquier hora." },
} as const;
export type GroupKey = keyof typeof GROUPS;

type Kind = "text" | "longtext" | "int" | "money" | "pct" | "bool";
interface Def { group: GroupKey; kind: Kind; label: string; help?: string; def: string | number | boolean; min?: number; max?: number; required?: boolean; placeholder?: string; maxLen?: number }

export const DEFS = {
  company_name: { group: "empresa", kind: "text", label: "Nombre comercial", def: "Cano Hogar", required: true, maxLen: 60 },
  company_legal: { group: "empresa", kind: "text", label: "Razón social", def: "", placeholder: "Cano Hogar S.A.S.", maxLen: 100 },
  company_nit: { group: "empresa", kind: "text", label: "NIT", def: "", placeholder: "900123456-7", maxLen: 30 },
  company_phone: { group: "empresa", kind: "text", label: "Teléfono / WhatsApp", def: "", placeholder: "300 123 4567", maxLen: 40 },
  company_email: { group: "empresa", kind: "text", label: "Correo", def: "", placeholder: "ventas@canohogar.com", maxLen: 100 },
  company_address: { group: "empresa", kind: "text", label: "Dirección", def: "", placeholder: "Cra 50 # 10-20, bodega 3", maxLen: 120 },
  company_city: { group: "empresa", kind: "text", label: "Ciudad", def: "Bogotá", maxLen: 60 },
  payment_info: { group: "empresa", kind: "longtext", label: "Datos para pagos", help: "Cuenta bancaria, Nequi, etc. Sale en los pedidos con precios y en los estados de cuenta.", def: "", placeholder: "Bancolombia ahorros 123-456789-00 a nombre de Cano Hogar S.A.S.", maxLen: 400 },
  doc_footer: { group: "empresa", kind: "longtext", label: "Nota al pie de la remisión", def: "Documento interno de despacho. No es factura de venta.", maxLen: 200 },

  default_credit_days: { group: "ventas", kind: "int", label: "Días de crédito para clientes nuevos", help: "0 = contado. Cada cliente se puede cambiar en su ficha.", def: 30, min: 0, max: 365 },
  overdue_bad_days: { group: "ventas", kind: "int", label: "La cartera vencida es urgente (roja) desde", help: "Días de vencida. Antes de eso se muestra en amarillo.", def: 30, min: 1, max: 365 },

  adjust_approval_pesos: { group: "inventario", kind: "money", label: "Ajustes de bodega que necesitan aprobación desde", help: "Valor a costo. 0 = nunca piden aprobación.", def: 500_000, min: 0, max: 1_000_000_000 },
  recount_pct: { group: "inventario", kind: "pct", label: "Pedir reconteo si la diferencia supera", def: 10, min: 0, max: 100 },
  safety_days: { group: "inventario", kind: "int", label: "Stock de seguridad (días de venta)", help: "Colchón para retrasos y picos de venta.", def: 15, min: 0, max: 365 },
  cover_days: { group: "inventario", kind: "int", label: "Cada pedido a proveedor debe cubrir (días de venta)", def: 60, min: 1, max: 365 },
  dead_days: { group: "inventario", kind: "int", label: "Producto sin movimiento (días sin vender)", help: "Desde cuántos días sin ventas un producto cuenta como inventario quieto.", def: 90, min: 15, max: 730 },

  passkeys_enabled: { group: "seguridad", kind: "bool", label: "Permitir entrar con huella o Face ID", help: "Cada persona lo activa en Mi cuenta, en su propio celular o computador.", def: true },
  require_2fa_admin: { group: "seguridad", kind: "bool", label: "Exigir verificación fuerte a los administradores", help: "Los administradores deben tener huella/Face ID o código de verificación para usar la herramienta.", def: false },
  session_days: { group: "seguridad", kind: "int", label: "La sesión se cierra sola después de (días)", help: "Aplica desde el próximo ingreso.", def: 7, min: 1, max: 30 },

  sofia_enabled: { group: "sofia", kind: "bool", label: "Sofía responde los mensajes", help: "Apagada, cada mensaje queda en Conversaciones para responderlo a mano y la persona recibe el mensaje de pausa.", def: true },
  sofia_changes: { group: "sofia", kind: "bool", label: "Permitir cambios por WhatsApp", help: "Pedidos, despachos, entradas, ajustes, traslados, clientes, devoluciones, aprobaciones… siempre con «¿Confirmo?» y según el rol de cada persona. Apagado, solo responde consultas.", def: true },
  sofia_money: { group: "sofia", kind: "bool", label: "Permitir pagos y cambios de precio por WhatsApp", help: "Solo administradores, siempre con «¿Confirmo?». Apágalo si prefieres que el dinero se registre solo en la app.", def: true },
  sofia_daily_cap_usd: { group: "sofia", kind: "int", label: "Tope de gasto diario en Claude", help: "Al llegar al tope deja de pensar hasta mañana y avisa que está en mantenimiento. 0 = sin tope.", def: 20, min: 0, max: 1000 },
  sofia_fee: { group: "sofia", kind: "money", label: "Mensualidad de Sofía", help: "Se compara con el valor del tiempo ahorrado en el informe «Lo que Sofía hizo». 0 = no mostrar la comparación.", def: 1_500_000, min: 0, max: 1_000_000_000 },
  sofia_hour_value: { group: "sofia", kind: "money", label: "Valor de una hora de trabajo de oficina", help: "Lo que le cuesta a la empresa una hora de un auxiliar (sueldo con prestaciones ÷ horas del mes). Valora el tiempo que Sofía ahorra. 0 = mostrar solo horas.", def: 15_000, min: 0, max: 10_000_000 },
  sofia_human_cost: { group: "sofia", kind: "money", label: "Costo mensual de un asistente de oficina", help: "Sueldo + prestaciones + seguridad social de la persona que haría este trabajo. El informe compara a Sofía contra contratarla. 0 = no mostrar la comparación.", def: 2_600_000, min: 0, max: 1_000_000_000 },
  cam_alerts: { group: "camaras", kind: "bool", label: "Alertas de noche por WhatsApp", help: "Si una cámara ve a una persona o un vehículo fuera del horario, Sofía les manda la foto a los administradores.", def: true },
  cam_open: { group: "camaras", kind: "int", label: "La bodega abre a las (hora)", help: "De 0 a 23. Antes de esta hora cuenta como fuera de horario.", def: 7, min: 0, max: 23 },
  cam_close: { group: "camaras", kind: "int", label: "Cierra a las (hora), lunes a viernes", def: 18, min: 1, max: 24 },
  cam_sat_close: { group: "camaras", kind: "int", label: "Cierra los sábados a las (hora)", help: "0 = no abre los sábados.", def: 13, min: 0, max: 24 },
  cam_sunday: { group: "camaras", kind: "bool", label: "Abre los domingos", help: "Apagado: todo el domingo cuenta como fuera de horario.", def: false },
  cam_cooldown: { group: "camaras", kind: "int", label: "Minutos entre alertas de la misma cámara", help: "Para no mandar diez fotos de la misma persona.", def: 10, min: 1, max: 240 },
  cam_days: { group: "camaras", kind: "int", label: "Días que se guardan las fotos en la app", help: "Las fotos viejas se borran solas. El video sigue en el computador de la oficina.", def: 30, min: 3, max: 120 },
  sofia_confirm_minutes: { group: "sofia", kind: "int", label: "Un cambio preparado vence a los", help: "Si la persona no responde «sí» en este tiempo, no se guarda.", def: 15, min: 3, max: 120 },
  sofia_notices: { group: "sofia_avisos", kind: "bool", label: "Sofía envía avisos por WhatsApp", help: "Apagado, no sale ningún resumen ni aviso, aunque las personas los tengan activos.", def: true },
  sofia_template: { group: "sofia_avisos", kind: "text", label: "Nombre de la plantilla aprobada en Meta", help: "Para escribirle a alguien que no ha hablado con Sofía en las últimas 24 horas. Vacío = solo escribe a quien habló hace poco.", def: "sofia_aviso", maxLen: 60, placeholder: "sofia_aviso" },
  sofia_template_lang: { group: "sofia_avisos", kind: "text", label: "Idioma de la plantilla", help: "El código que eligieron al crearla en Meta (es, es_CO, es_ES…).", def: "es", required: true, maxLen: 10 },
  merge_ignore_words: { group: "inventario", kind: "longtext", label: "Palabras que no cuentan al unificar productos", help: "Además de colores, medidas (1cm, 1,50m, 150x200) y acabados (estampada, lisa…), estas palabras se ignoran al agrupar en Productos → Unificar. Separadas por coma. Ej.: premium, nueva, importada.", def: "", placeholder: "premium, nueva, importada", maxLen: 500 },
  sofia_autopilot: { group: "sofia_piloto", kind: "bool", label: "Lista de acciones cada mañana", help: "Después del resumen, Sofía manda lo que ya hizo y una lista numerada de lo que propone. Se responde «1 y 3», «todas» o «ninguna».", def: true },
  sofia_autopilot_auto: { group: "sofia_piloto", kind: "bool", label: "Hacer sola lo de bajo riesgo", help: "Borradores de órdenes de compra a proveedores nacionales, tareas de seguimiento a los vendedores y avisos a bodega por pedidos atrasados. Nada con dinero. Apagado, todo va a la lista para que lo apruebes.", def: true },
  autopilot_quote_days: { group: "sofia_piloto", kind: "int", label: "Seguir una cotización sin respuesta a los (días)", def: 3, min: 1, max: 60 },
  autopilot_late_days: { group: "sofia_piloto", kind: "int", label: "Pedido sin despachar se considera atrasado a los (días)", def: 2, min: 1, max: 30 },
  autopilot_payables_days: { group: "sofia_piloto", kind: "int", label: "Avisar pagos a proveedores que vencen en (días)", def: 5, min: 0, max: 30 },
  sofia_guardian: { group: "sofia_piloto", kind: "bool", label: "Revisión de la noche", help: "A las 9 p. m. Sofía revisa ventas bajo costo, descuentos raros, pagos repetidos, ajustes grandes, pagos sin comprobante y existencias negativas. Solo escribe si encuentra algo.", def: true },
  guardian_discount_pct: { group: "sofia_piloto", kind: "pct", label: "Descuento inusual desde", help: "Pedidos del día con un descuento sobre el precio de lista mayor que este %.", def: 20, min: 1, max: 100 },
  cash_balance: { group: "sofia_piloto", kind: "money", label: "Saldo en bancos", help: "El dinero disponible hoy, sumando las cuentas. Con él Sofía calcula la caja de las próximas semanas. Se puede actualizar diciéndole «el saldo en bancos es…».", def: 0, min: 0, max: 100_000_000_000 },
  cash_balance_on: { group: "sofia_piloto", kind: "text", label: "Fecha del saldo", help: "AAAA-MM-DD. Sofía la pone sola cuando le das el saldo.", def: "", placeholder: "2026-12-17", maxLen: 10 },
  cash_min: { group: "sofia_piloto", kind: "money", label: "Avisar si la caja proyectada baja de", help: "0 = avisar solo si queda en negativo.", def: 0, min: 0, max: 100_000_000_000 },
  quote_valid_days: { group: "vendedores", kind: "int", label: "Validez de una cotización (días)", help: "Cada cotización se puede cambiar al crearla.", def: 15, min: 1, max: 180 },
  commission_pct: { group: "vendedores", kind: "pct", label: "Comisión de los vendedores", help: "0 = no se calculan comisiones. Cada vendedor puede tener su propio % en Usuarios.", def: 0, min: 0, max: 50 },
  commission_on_paid: { group: "vendedores", kind: "bool", label: "Comisión sobre lo recaudado", help: "Encendido: se paga cuando el cliente paga. Apagado: sobre lo despachado en el mes.", def: true },
  crm_dormant_days: { group: "vendedores", kind: "int", label: "Cliente dormido después de", help: "Días sin comprar (o el doble de lo que suele tardar entre compras) para avisar al vendedor.", def: 45, min: 7, max: 365 },
  store_enabled: { group: "tienda", kind: "bool", label: "Tienda en línea activa", help: "Apagada, los enlaces enviados a los clientes muestran un aviso y no reciben pedidos.", def: true },
  store_show_qty: { group: "tienda", kind: "bool", label: "Mostrar cantidades exactas", help: "Apagado, el cliente solo ve «Disponible», «Pocas unidades», «En camino» o «Agotado».", def: false },
  store_show_out: { group: "tienda", kind: "bool", label: "Mostrar productos agotados", help: "Encendido, aparecen como «Agotado» (o «En camino» si viene en un contenedor) y no se pueden pedir.", def: true },
  store_low_qty: { group: "tienda", kind: "int", label: "«Pocas unidades» desde", help: "Con esta cantidad disponible o menos, el producto aparece con «Pocas unidades».", def: 10, min: 1, max: 100000 },
  store_min_order: { group: "tienda", kind: "money", label: "Pedido mínimo (pesos)", help: "0 = sin mínimo.", def: 0, min: 0, max: 1000000000 },
  store_welcome: { group: "tienda", kind: "longtext", label: "Mensaje de bienvenida", def: "Bienvenido a la tienda de Cano Hogar. Estos son tus precios. Arma tu pedido y lo confirmamos enseguida.", required: true, maxLen: 300 },
  sofia_pause_message: { group: "sofia", kind: "longtext", label: "Mensaje mientras está en pausa", def: "Sofía está en pausa en este momento. Un administrador te responde pronto 🙏", required: true, maxLen: 300 },
} as const satisfies Record<string, Def>;

export type SettingKey = keyof typeof DEFS;
type ValueOf<K extends SettingKey> = (typeof DEFS)[K]["def"] extends boolean ? boolean : (typeof DEFS)[K]["def"] extends number ? number : string;
export type Settings = { [K in SettingKey]: ValueOf<K> };

export const keysOf = (g: GroupKey) => (Object.keys(DEFS) as SettingKey[]).filter((k) => DEFS[k].group === g);
const def = (k: SettingKey): Def => DEFS[k];

/** Turns the stored text back into a value; anything broken falls back to the default. */
export function decode(k: SettingKey, raw: string | undefined): string | number | boolean {
  const d = def(k);
  if (raw == null) return d.def;
  if (d.kind === "bool") return raw === "1" || raw === "true";
  if (d.kind === "text" || d.kind === "longtext") return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return d.def;
  if (d.min != null && n < d.min) return d.def;
  if (d.max != null && n > d.max) return d.def;
  return n;
}

export const encode = (v: string | number | boolean) => typeof v === "boolean" ? (v ? "1" : "0") : String(v);

export class SettingError extends Error {}

/** Reads what a person typed in the form. Throws a message they can understand. */
export function parse(k: SettingKey, input: FormDataEntryValue | null): string | number | boolean {
  const d = def(k);
  if (d.kind === "bool") return input === "on" || input === "1" || input === "true";
  const txt = String(input ?? "").trim();
  if (d.kind === "text" || d.kind === "longtext") {
    const v = d.kind === "text" ? txt.replace(/\s+/g, " ") : txt.replace(/\r\n/g, "\n");
    if (d.required && !v) throw new SettingError(`«${d.label}» no puede quedar vacío.`);
    if (d.maxLen && v.length > d.maxLen) throw new SettingError(`«${d.label}» admite máximo ${d.maxLen} caracteres.`);
    return v;
  }
  if (!txt) throw new SettingError(`Escribe un número en «${d.label}».`);
  const clean = d.kind === "money" ? txt.replace(/[$.\s]/g, "").replace(/,\d{1,2}$/, "") : txt.replace(/\s/g, "").replace(",", ".");
  const n = Number(clean);
  if (!Number.isFinite(n)) throw new SettingError(`«${d.label}» debe ser un número.`);
  if ((d.kind === "int" || d.kind === "money") && !Number.isInteger(n)) throw new SettingError(`«${d.label}» debe ser un número entero.`);
  if (d.min != null && n < d.min) throw new SettingError(`«${d.label}» debe ser al menos ${d.min}.`);
  if (d.max != null && n > d.max) throw new SettingError(`«${d.label}» debe ser máximo ${new Intl.NumberFormat("es-CO").format(d.max)}.`);
  return n;
}

/** All settings, read once per request. */
export const getAllSettings = cache(async (): Promise<Settings> => {
  const rows = await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const out = {} as Record<SettingKey, string | number | boolean>;
  for (const k of Object.keys(DEFS) as SettingKey[]) out[k] = decode(k, map.get(k));
  return out as Settings;
});

/**
 * Saves the given values. Only what actually changed is written, each change goes to the history.
 * Returns how many settings changed.
 */
export async function saveSettings(values: Partial<Record<SettingKey, string | number | boolean>>, userId: number) {
  const keys = Object.keys(values) as SettingKey[];
  if (keys.some((k) => !(k in DEFS))) throw new SettingError("Ajuste desconocido.");
  if (!keys.length) return 0;
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(appSettings).where(inArray(appSettings.key, keys));
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    let changed = 0;
    for (const k of keys) {
      const next = encode(values[k]!);
      const before = stored.get(k);
      const effective = encode(decode(k, before));
      if (before != null ? before === next : effective === next) continue;
      await tx.insert(appSettings).values({ key: k, value: next, updatedBy: userId })
        .onConflictDoUpdate({ target: appSettings.key, set: { value: next, updatedBy: userId, updatedAt: new Date() } });
      await tx.insert(settingChanges).values({ key: k, oldValue: before ?? effective, newValue: next, userId });
      changed++;
    }
    return changed;
  });
}

/** Saves one section of the Configuración page from its form. */
export async function saveGroup(g: GroupKey, form: FormData, userId: number) {
  const values: Partial<Record<SettingKey, string | number | boolean>> = {};
  for (const k of keysOf(g)) values[k] = parse(k, form.get(k));
  return saveSettings(values, userId);
}

/** How a value reads in the history ("Sí", "$ 500.000", "15"). */
export function show(k: string, raw: string | null) {
  if (!(k in DEFS)) return raw ?? "—";
  const d = def(k as SettingKey);
  if (raw == null || raw === "") return "(vacío)";
  if (d.kind === "bool") return raw === "1" || raw === "true" ? "Sí" : "No";
  if (d.kind === "money") return "$ " + new Intl.NumberFormat("es-CO").format(Number(raw));
  if (d.kind === "pct") return raw.replace(".", ",") + " %";
  return raw.length > 60 ? raw.slice(0, 58) + "…" : raw;
}
export const labelOf = (k: string) => (k in DEFS ? def(k as SettingKey).label : k);

export async function recentChanges(limit = 30) {
  return db.select({ id: settingChanges.id, key: settingChanges.key, oldValue: settingChanges.oldValue, newValue: settingChanges.newValue, at: settingChanges.at, name: users.name })
    .from(settingChanges).leftJoin(users, eq(users.id, settingChanges.userId)).orderBy(desc(settingChanges.id)).limit(limit);
}

/** Company block for documents. */
export async function company() {
  const s = await getAllSettings();
  const idLine = [s.company_legal, s.company_nit && `NIT ${s.company_nit}`].filter(Boolean).join(" · ");
  const contactLine = [s.company_address, s.company_city, s.company_phone, s.company_email].filter(Boolean).join(" · ");
  return { name: s.company_name, idLine, contactLine, paymentInfo: s.payment_info, docFooter: s.doc_footer };
}
