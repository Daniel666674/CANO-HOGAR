// Label print list encoded in the address, so any screen can link to a ready-to-print list:
//   /labels?items=p12x24,k3x2   → 24 labels of product 12 and 2 labels of pack 3.
export interface LabelItem { kind: "p" | "k"; id: number; n: number }
export const MAX_LABELS = 5000; // a full container of units (one label each) in one print run

export function encodeItems(items: LabelItem[]) {
  return items.filter((i) => i.n > 0).map((i) => `${i.kind}${i.id}x${Math.min(i.n, MAX_LABELS)}`).join(",");
}

export function decodeItems(v: string | undefined | null): LabelItem[] {
  const out = new Map<string, LabelItem>();
  for (const part of (v ?? "").split(",")) {
    const m = /^([pk])(\d{1,9})x(\d{1,4})$/.exec(part.trim());
    if (!m) continue;
    const key = m[1] + m[2], n = Math.min(Number(m[3]), MAX_LABELS);
    if (n > 0) out.set(key, { kind: m[1] as "p" | "k", id: Number(m[2]), n });
  }
  return [...out.values()];
}

export const labelsHref = (items: LabelItem[]) => `/labels?items=${encodeItems(items)}`;

/** One label per unit for whole-unit products (rolls, units, packs); one per product for meters and kilos. */
export const labelsFor = (qty: number, whole: boolean) => (whole ? Math.max(0, Math.min(Math.ceil(qty), MAX_LABELS)) : qty > 0 ? 1 : 0);
