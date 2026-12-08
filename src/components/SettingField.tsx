import { DEFS, type SettingKey } from "@/lib/settings";

/** What goes after the number (días, %, pesos). */
const UNIT: Partial<Record<SettingKey, string>> = {
  default_credit_days: "días", overdue_bad_days: "días de vencida", safety_days: "días", cover_days: "días", dead_days: "días", session_days: "días",
  sofia_daily_cap_usd: "US$ por día", sofia_confirm_minutes: "minutos",
  recount_pct: "%", adjust_approval_pesos: "pesos",
};

export function SettingField({ k, v }: { k: SettingKey; v: string | number | boolean }) {
  const d = DEFS[k] as (typeof DEFS)[SettingKey] & { help?: string; placeholder?: string; maxLen?: number; min?: number; max?: number; required?: boolean };
  const id = `f-${k}`;
  const info = <div><label htmlFor={id} style={{ display: "contents" }}><b>{d.label}</b></label>{d.help && <small>{d.help}</small>}</div>;
  if (d.kind === "bool") return (
    <div className="set-row">{info}<div><label className="switch"><input id={id} type="checkbox" name={k} defaultChecked={!!v} /><span className="on">Activado</span><span className="off">Apagado</span></label></div></div>
  );
  if (d.kind === "longtext") return (
    <div className="set-row">{info}<div><textarea id={id} name={k} defaultValue={String(v)} placeholder={d.placeholder} maxLength={d.maxLen} rows={3} /></div></div>
  );
  if (d.kind === "text") return (
    <div className="set-row">{info}<div><input id={id} name={k} defaultValue={String(v)} placeholder={d.placeholder} maxLength={d.maxLen} required={d.required} /></div></div>
  );
  const shown = d.kind === "money" ? new Intl.NumberFormat("es-CO").format(Number(v)) : String(v).replace(".", ",");
  return (
    <div className="set-row">{info}<div className="unit">
      {d.kind === "money" && <span>$</span>}
      <input id={id} name={k} defaultValue={shown} inputMode={d.kind === "pct" ? "decimal" : "numeric"} required />
      {UNIT[k] && d.kind !== "money" && <span>{UNIT[k]}</span>}
    </div></div>
  );
}

