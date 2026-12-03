/** CSV helpers. Exports use ";" (what Excel expects in Spanish locales); import accepts "," or ";". */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + rows.map((r) => r.map(esc).join(";")).join("\r\n") + "\r\n";
}

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, "");
  // Pick the separator that appears most on the busiest of the first lines (bank files often start with a title block).
  const sample = text.split(/\r?\n/, 15);
  const score = (d: string) => Math.max(0, ...sample.map((l) => l.split(d).length - 1));
  const delim = [",", ";", "\t"].reduce((best, d) => (score(d) > score(best) ? d : best), ",");
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

/** Parses amounts typed the Colombian way ("12.500", "$ 12.500,50") or the English way ("12,500.50"). */
export function parseAmount(raw: string): number {
  let s = raw.replace(/[$\s]/g, "");
  if (!s) return 0;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
