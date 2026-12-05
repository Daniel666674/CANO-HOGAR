import { SUPPLIER_KINDS } from "@/lib/import-costing";
import type { suppliers } from "@/db/schema";
import { TaxIdGuard } from "@/components/TaxIdGuard";

type S = Partial<typeof suppliers.$inferSelect>;

/** Fields of the supplier form (inside a .fields form). */
export function SupplierFields({ s = {}, finance }: { s?: S; finance: boolean }) {
  return (
    <>
      <label>Nombre<input name="name" required defaultValue={s.name ?? ""} /></label>
      <label>Tipo<select name="kind" defaultValue={s.kind ?? "fabricante"}>{Object.entries(SUPPLIER_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label>País<input name="country" defaultValue={s.country ?? ""} placeholder="China, India, Colombia…" /></label>
      <label>NIT / RUT / identificación<input name="taxId" defaultValue={s.taxId ?? ""} /></label>
      <TaxIdGuard kind="supplier" field="taxId" excludeId={s.id} initial={s.taxId} />
      <label>Contacto<input name="contactName" defaultValue={s.contactName ?? ""} placeholder="Nombre de la persona" /></label>
      <label>Teléfono / WhatsApp<input name="phone" inputMode="tel" defaultValue={s.phone ?? ""} /></label>
      <label>Correo<input name="email" type="email" defaultValue={s.email ?? ""} /></label>
      <label>Días de entrega<input name="leadTimeDays" type="number" min="0" max="365" defaultValue={s.leadTimeDays ?? ""} placeholder="Desde que se pide hasta que está en bodega" /></label>
      <label>Factura en<select name="currency" defaultValue={s.currency ?? "USD"}><option value="USD">Dólares (US$)</option><option value="COP">Pesos</option></select></label>
      {finance && <label>Anticipo usual (%)<input name="depositPct" type="number" min="0" max="100" defaultValue={s.depositPct ?? ""} placeholder="Ej. 30" /></label>}
      {finance && <label className="wide">Condiciones de pago<input name="paymentTerms" defaultValue={s.paymentTerms ?? ""} placeholder="30% anticipo, 70% contra copia del BL" /></label>}
      {finance && <label className="wide">Datos bancarios<input name="bankInfo" defaultValue={s.bankInfo ?? ""} placeholder="Banco, SWIFT, cuenta" /></label>}
      <label className="wide">Notas<input name="notes" defaultValue={s.notes ?? ""} /></label>
    </>
  );
}
