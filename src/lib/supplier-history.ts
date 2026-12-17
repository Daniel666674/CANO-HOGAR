// A supplier's full history with the company: containers (as the maker, or paid for freight, customs, trucking…),
// what was bought and paid, how fast and on time it delivers, and the TRM paid. Used on Proveedores and its ficha.
import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface SupplierHistory {
  supplierId: number;
  containers: number; inTransit: number; atPort: number; received: number;
  firstOn: string | null; lastOn: string | null;
  billedUsd: number; billedCop: number; paidCop: number;   // cents
  fobUsd: number;                                          // cents, from the container lines (maker only)
  units: number; products: number;                         // received (maker only)
  transitDays: number | null; leadDays: number | null;     // sailing → arrival; order → arrival
  onTime: number | null; measured: number;                 // % arrived by the ETA, over `measured` containers
  fxPaid: number | null;                                   // average TRM paid on its dollar abonos
}

export interface YearRow { supplierId: number; year: number; containers: number; billedUsd: number; billedCop: number; paidCop: number; units: number }

const n = (v: unknown) => (v == null ? 0 : Number(v));
const nn = (v: unknown) => (v == null ? null : Number(v));

/** Containers linked to each supplier: the ones it sold, and the ones it is paid something for. */
const LINKS = sql`
  links as (
    select s.supplier_id, s.id as shipment_id from shipments s where s.supplier_id is not null and s.status <> 'cancelled'
    union
    select c.supplier_id, c.shipment_id from import_costs c join shipments s on s.id = c.shipment_id
      where c.supplier_id is not null and c.voided_at is null and s.status <> 'cancelled'
  ),
  costs as (
    select coalesce(c.supplier_id, s.supplier_id) as supplier_id, c.id, c.shipment_id, c.currency, c.amount_cents
    from import_costs c join shipments s on s.id = c.shipment_id
    where c.voided_at is null and s.status <> 'cancelled' and (c.supplier_id is not null or (c.concept = 'mercancia' and s.supplier_id is not null))
  )`;

export async function supplierHistory(supplierId?: number): Promise<Map<number, SupplierHistory>> {
  const only = supplierId ? sql`where l.supplier_id = ${supplierId}` : sql``;
  const rows = await db.execute<Record<string, unknown>>(sql`
    with ${LINKS}
    select l.supplier_id,
      count(*)::int as containers,
      count(*) filter (where s.status = 'transit')::int as in_transit,
      count(*) filter (where s.status = 'port')::int as at_port,
      count(*) filter (where s.status = 'received')::int as received,
      min(coalesce(s.ordered_on, s.etd, s.created_at::date))::text as first_on,
      max(coalesce(s.ordered_on, s.etd, s.created_at::date))::text as last_on,
      avg(s.arrived_on - s.etd) filter (where s.arrived_on is not null and s.etd is not null and s.arrived_on >= s.etd)::float8 as transit_days,
      avg(s.arrived_on - s.ordered_on) filter (where s.arrived_on is not null and s.ordered_on is not null and s.arrived_on >= s.ordered_on)::float8 as lead_days,
      count(*) filter (where s.arrived_on is not null and s.eta is not null)::int as measured,
      (100.0 * count(*) filter (where s.arrived_on is not null and s.eta is not null and s.arrived_on <= s.eta)
        / nullif(count(*) filter (where s.arrived_on is not null and s.eta is not null), 0))::float8 as on_time,
      (select coalesce(sum(c.amount_cents), 0) from costs c where c.supplier_id = l.supplier_id and c.currency = 'USD')::float8 as billed_usd,
      (select coalesce(sum(c.amount_cents), 0) from costs c where c.supplier_id = l.supplier_id and c.currency = 'COP')::float8 as billed_cop,
      (select coalesce(sum(p.cop_cents), 0) from import_payments p join costs c on c.id = p.cost_id where c.supplier_id = l.supplier_id and p.voided_at is null)::float8 as paid_cop,
      (select sum(p.cop_cents)::float8 / nullif(sum(p.amount_cents), 0) from import_payments p join costs c on c.id = p.cost_id
        where c.supplier_id = l.supplier_id and c.currency = 'USD' and p.voided_at is null) as fx_paid,
      (select coalesce(sum(sl.qty_expected * sl.unit_price_usd * 100), 0) from shipment_lines sl join shipments x on x.id = sl.shipment_id
        where x.supplier_id = l.supplier_id and x.status <> 'cancelled')::float8 as fob_usd,
      (select coalesce(sum(sl.qty_received), 0) from shipment_lines sl join shipments x on x.id = sl.shipment_id
        where x.supplier_id = l.supplier_id and x.status = 'received')::float8 as units,
      (select count(distinct sl.product_id) from shipment_lines sl join shipments x on x.id = sl.shipment_id
        where x.supplier_id = l.supplier_id and x.status <> 'cancelled')::int as products
    from links l join shipments s on s.id = l.shipment_id
    ${only}
    group by l.supplier_id`);
  const out = new Map<number, SupplierHistory>();
  for (const r of rows) {
    const id = Number(r.supplier_id);
    out.set(id, {
      supplierId: id, containers: n(r.containers), inTransit: n(r.in_transit), atPort: n(r.at_port), received: n(r.received),
      firstOn: (r.first_on as string) ?? null, lastOn: (r.last_on as string) ?? null,
      billedUsd: n(r.billed_usd), billedCop: n(r.billed_cop), paidCop: n(r.paid_cop), fobUsd: Math.round(n(r.fob_usd)),
      units: n(r.units), products: n(r.products),
      transitDays: nn(r.transit_days) == null ? null : Math.round(n(r.transit_days)), leadDays: nn(r.lead_days) == null ? null : Math.round(n(r.lead_days)),
      onTime: nn(r.on_time) == null ? null : Math.round(n(r.on_time)), measured: n(r.measured),
      fxPaid: nn(r.fx_paid) == null ? null : Math.round(n(r.fx_paid) * 100) / 100,
    });
  }
  return out;
}

/** The same history year by year (by order or sailing date), newest first. */
export async function supplierYears(supplierId: number): Promise<YearRow[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    with ${LINKS},
    yr as (select l.supplier_id, s.id, extract(year from coalesce(s.ordered_on, s.etd, s.created_at::date))::int as year, s.status
      from links l join shipments s on s.id = l.shipment_id where l.supplier_id = ${supplierId})
    select y.year, count(*)::int as containers,
      (select coalesce(sum(c.amount_cents), 0) from costs c join yr z on z.id = c.shipment_id and z.year = y.year where c.supplier_id = ${supplierId} and c.currency = 'USD')::float8 as billed_usd,
      (select coalesce(sum(c.amount_cents), 0) from costs c join yr z on z.id = c.shipment_id and z.year = y.year where c.supplier_id = ${supplierId} and c.currency = 'COP')::float8 as billed_cop,
      (select coalesce(sum(p.cop_cents), 0) from import_payments p join costs c on c.id = p.cost_id join yr z on z.id = c.shipment_id and z.year = y.year
        where c.supplier_id = ${supplierId} and p.voided_at is null)::float8 as paid_cop,
      (select coalesce(sum(sl.qty_received), 0) from shipment_lines sl join shipments x on x.id = sl.shipment_id join yr z on z.id = x.id and z.year = y.year
        where x.supplier_id = ${supplierId} and x.status = 'received')::float8 as units
    from yr y group by y.year order by y.year desc`);
  return [...rows].map((r) => ({ supplierId, year: n(r.year), containers: n(r.containers), billedUsd: n(r.billed_usd), billedCop: n(r.billed_cop), paidCop: n(r.paid_cop), units: n(r.units) }));
}
