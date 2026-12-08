// WhatsApp numbers: stored as digits with the country code (Colombia 57), the way WhatsApp sends them.

/** "300 123 4567", "+57 300-123-4567", "573001234567" → "573001234567". Null if it doesn't look like a phone. */
export function normalizePhone(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length === 10 && d.startsWith("3")) return "57" + d; // Colombian mobile without country code
  if (d.length >= 11 && d.length <= 15) return d;
  return null;
}

/** 573001234567 → "+57 300 123 4567" */
export function formatPhone(p: string | null | undefined) {
  if (!p) return "";
  const m = /^57(\d{3})(\d{3})(\d{4})$/.exec(p);
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : "+" + p;
}
