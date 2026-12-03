import Link from "next/link";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { alerts, type Alert } from "@/lib/alerts";
import { Empty, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const TONE = { bad: "out", warn: "low", info: "" } as const;
const LEVEL = { bad: "Urgente", warn: "Atención", info: "Para saber" } as const;

export default async function AlertsPage() {
  await requireUser();
  const list = await alerts(seesFinance(await currentUser()));
  const areas = new Map<string, Alert[]>();
  for (const a of list) areas.set(a.area, [...(areas.get(a.area) ?? []), a]);
  const bad = list.filter((a) => a.level === "bad").length;

  return (
    <>
      <PageHead title="Alertas" sub={list.length ? `${list.length} pendientes${bad ? ` · ${bad} urgentes` : ""}. Lo mismo llega cada mañana por correo si está configurado.` : "Todo en orden."} />
      {list.length === 0 ? <div className="card"><Empty title="Sin alertas">No hay documentos por vencer, cartera vencida ni productos agotados.</Empty></div> : (
        [...areas].map(([area, items]) => (
          <div className="card flush" key={area}>
            <div className="card-head"><h2>{area}</h2><span className="muted small">{items.length}</span></div>
            <ul className="alertlist">{items.map((a, i) => (
              <li key={i}>
                <span className={"pill " + TONE[a.level]}>{LEVEL[a.level]}</span>
                <div className="grow"><Link href={a.href}><b>{a.title}</b></Link><div className="muted small">{a.detail}</div></div>
              </li>
            ))}</ul>
          </div>
        ))
      )}
    </>
  );
}
