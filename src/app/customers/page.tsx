import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { customerRow, customerSchema } from "@/lib/customer-form";
import { customerSummaries, listCustomers } from "@/lib/sales";
import { dateTime, int, money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { CustomerFields } from "@/components/CustomerFields";
import { customerFormOptions } from "@/lib/price-lists";
import { getAllSettings } from "@/lib/settings";
import { taxIdProblem } from "@/lib/tax-id";

export const dynamic = "force-dynamic";

async function createCustomer(formData: FormData) {
  "use server";
  const me = await requireUser();
  const p = customerSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) redirect(msg("/customers", "error", p.error.issues[0].message));
  const dup = await taxIdProblem("customer", p.data.nit, formData);
  if (dup) redirect(msg("/customers", "error", dup));
  let id = 0;
  try {
    [{ id }] = await db.insert(customers).values({ creditDays: (await getAllSettings()).default_credit_days, ...customerRow(p.data, seesFinance(me)) }).returning({ id: customers.id });
  } catch { redirect(msg("/customers", "error", "No se pudo crear el cliente. Revisa los datos.")); }
  redirect(msg(`/customers/${id}`, "ok", "Cliente creado."));
}

const FILTERS = [["all", "Activos"], ["debt", "Con saldo"], ["overdue", "Con vencidos"], ["inactive", "Inactivos"]] as const;

export default async function Customers({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const fin = seesFinance(await currentUser());
  const q = one(sp.q)?.trim().toLowerCase() ?? "";
  const f = (fin ? one(sp.f) : one(sp.f) === "inactive" ? "inactive" : undefined) ?? "all";
  const [all, sums] = await Promise.all([listCustomers(true), customerSummaries()]);
  let rows = all.filter((c) => (f === "inactive" ? !c.active : c.active));
  if (f === "debt") rows = rows.filter((c) => (sums.get(c.id)?.open ?? 0) > 0);
  if (f === "overdue") rows = rows.filter((c) => (sums.get(c.id)?.overdue ?? 0) > 0);
  if (q) rows = rows.filter((c) => [c.name, c.nit ?? "", c.city ?? "", c.contact ?? ""].some((v) => v.toLowerCase().includes(q)));
  if (fin) rows.sort((a, b) => (sums.get(b.id)?.overdue ?? 0) - (sums.get(a.id)?.overdue ?? 0) || (sums.get(b.id)?.open ?? 0) - (sums.get(a.id)?.open ?? 0) || a.name.localeCompare(b.name));
  const totalOpen = rows.reduce((s, c) => s + (sums.get(c.id)?.open ?? 0), 0);
  const totalOver = rows.reduce((s, c) => s + (sums.get(c.id)?.overdue ?? 0), 0);

  return (
    <>
      <PageHead title="Clientes" sub="Fabricantes y empresas a las que les vendes. Cada uno con sus días de crédito y su cartera.">
        <a className="btn" href="#nuevo">Nuevo cliente</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {fin && (
        <div className="stats">
          <div className="stat"><span>Clientes activos</span><b>{int(all.filter((c) => c.active).length)}</b></div>
          <div className="stat"><span>Por cobrar (esta lista)</span><b>{money(totalOpen)}</b></div>
          <div className={"stat" + (totalOver ? " bad" : " good")}><span>Vencido</span><b>{money(totalOver)}</b></div>
        </div>
      )}
      <div className="chips">
        {FILTERS.filter(([k]) => fin || k === "all" || k === "inactive").map(([k, label]) => (
          <Link key={k} className={"chip" + (f === k ? " on" : "")} href={`/customers?f=${k}${q ? `&q=${encodeURIComponent(q)}` : ""}`}>{label}</Link>
        ))}
      </div>
      <form className="filters" action="/customers">
        <input type="hidden" name="f" value={f} />
        <label className="grow">Buscar<input type="search" name="q" defaultValue={one(sp.q)} placeholder="Nombre, NIT, ciudad o contacto" /></label>
        <button>Buscar</button>
      </form>
      <div className="card flush">
        {rows.length === 0 ? <Empty title={all.length ? "Sin resultados" : "Aún no tienes clientes"}>{all.length ? "Prueba con otro filtro." : "Crea el primero abajo."}</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Cliente</th><th className="hide-sm">Ciudad</th><th className="hide-sm">Contacto</th>
              {fin && <><th className="num">Crédito</th><th className="num">Por cobrar</th><th className="num">Vencido</th></>}
              <th className="num hide-sm">Por despachar</th><th className="hide-sm">Último pedido</th></tr></thead>
            <tbody>{rows.map((c) => {
              const s = sums.get(c.id);
              return (
                <tr key={c.id}>
                  <td><Link className="row" href={`/customers/${c.id}`}>{c.name}</Link><div className="muted small">{c.nit ? `NIT ${c.nit}` : "Sin NIT"}</div></td>
                  <td className="hide-sm">{c.city ?? "—"}</td>
                  <td className="hide-sm">{c.contact ?? "—"}{c.phone && <div className="muted small">{c.phone}</div>}</td>
                  {fin && <>
                    <td className="num">{c.creditDays === 0 ? "Contado" : `${c.creditDays} días`}</td>
                    <td className="num">{s?.open ? money(s.open) : "—"}{s?.credit ? <div className="small" style={{ color: "var(--in)" }}>A favor {money(s.credit)}</div> : null}</td>
                    <td className="num">{s?.overdue ? <span className="pill out">{money(s.overdue)} · {s.max_days} d</span> : "—"}</td>
                  </>}
                  <td className="num hide-sm">{s?.pending_orders || "—"}</td>
                  <td className="hide-sm muted small">{s?.last_order ? dateTime(new Date(s.last_order)) : "—"}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </div>
      <div className="card" id="nuevo">
        <h2>Nuevo cliente</h2>
        <form action={createCustomer} className="fields">
          <CustomerFields finance={fin} defaultCreditDays={(await getAllSettings()).default_credit_days} {...(fin ? await customerFormOptions() : {})} />
          <button>Crear cliente</button>
        </form>
      </div>
    </>
  );
}
