import type { Customer } from "@/db/schema";
import { TaxIdGuard } from "@/components/TaxIdGuard";

/** Fields for creating and editing a customer. Credit terms only for administrators. */
export function CustomerFields({ c, finance, defaultCreditDays = 30 }: { c?: Customer; finance: boolean; defaultCreditDays?: number }) {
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
        </>
      ) : null}
      <label>Notas<input name="notes" defaultValue={c?.notes ?? ""} /></label>
    </>
  );
}
