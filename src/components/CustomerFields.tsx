import type { Customer } from "@/db/schema";
import { TaxIdGuard } from "@/components/TaxIdGuard";

/** Fields for creating and editing a customer. Credit terms only for administrators. */
export interface Opt { id: number; name: string }
export function CustomerFields({ c, finance, defaultCreditDays = 30, lists = [], sellers = [] }: { c?: Customer; finance: boolean; defaultCreditDays?: number; lists?: Opt[]; sellers?: Opt[] }) {
  return (
    <>
      <label>Razón social<input name="name" required defaultValue={c?.name} placeholder="Confecciones Andina SAS" /></label>
      <label>NIT / RUT<input name="nit" defaultValue={c?.nit ?? ""} placeholder="900123456-7" /></label>
      <TaxIdGuard kind="customer" field="nit" excludeId={c?.id} initial={c?.nit} />
      <label>Contacto<input name="contact" defaultValue={c?.contact ?? ""} placeholder="Nombre de quien compra" /></label>
      <label>Teléfono / WhatsApp<input name="phone" defaultValue={c?.phone ?? ""} inputMode="tel" /></label>
      <label>Correo<input name="email" type="email" defaultValue={c?.email ?? ""} /></label>
      <label>Ciudad<input name="city" defaultValue={c?.city ?? ""} placeholder="Medellín" /></label>
      <label>Dirección de entrega<input name="address" defaultValue={c?.address ?? ""} /></label>
      {finance ? (
        <>
          <label>Días de crédito<input name="creditDays" type="number" min="0" max="365" step="1" required defaultValue={c?.creditDays ?? defaultCreditDays} /></label>
          <label>Cupo de crédito (COP)<input name="creditLimit" inputMode="numeric" defaultValue={c?.creditLimitCents ? c.creditLimitCents / 100 : ""} placeholder="Opcional" /></label>
          <label>Lista de precios<select name="priceListId" defaultValue={c?.priceListId ?? ""}><option value="">Precio de lista</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          <label>Vendedor a cargo<select name="sellerId" defaultValue={c?.sellerId ?? ""}><option value="">Sin asignar</option>{sellers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        </>
      ) : null}
      <label>Notas<input name="notes" defaultValue={c?.notes ?? ""} /></label>
    </>
  );
}
