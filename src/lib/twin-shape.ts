// Bodega virtual: the shape of a warehouse floor plan, shared by the server and the browser (no database here).
// Everything is in meters, measured from the top-left corner of the plan.

export const ZONE_ROLES = ["recepcion", "despacho", "devoluciones", "oficina", "otro"] as const;
export type ZoneRole = (typeof ZONE_ROLES)[number];
export const ZONE_LABEL: Record<ZoneRole, string> = {
  recepcion: "Recepción", despacho: "Despacho", devoluciones: "Devoluciones", oficina: "Oficina", otro: "Zona",
};

export interface Rack {
  id: string; kind: "rack";
  /** Letters that start the bins of this rack: "A" holds A-1, A-2-3… */
  code: string;
  x: number; y: number; w: number; h: number;
  /** Sections along the long side (A-1 … A-n). */
  modules: number;
  /** Shelves, from the floor up (A-2-1 … A-2-n). */
  levels: number;
  heightM: number;
}
export interface Zone { id: string; kind: "zona"; role: ZoneRole; label: string; x: number; y: number; w: number; h: number }
export type El = Rack | Zone;
export interface Layout { widthM: number; depthM: number; elements: El[] }

/** Where something happens on the plan: a rack section, or a work zone. */
export interface Spot { rackId?: string; module?: number; level?: number; zone?: ZoneRole }

export const LIMITS = { minSide: 2, maxSide: 500, maxElements: 300, maxModules: 60, maxLevels: 12, maxHeight: 15 };

const r2 = (n: number) => Math.round(n * 4) / 4; // quarter-meter steps
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const numOr = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : d);

export const normCode = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

/** "A-2-3", "A2", "a 2 3", "EST B-10" → { code: "A", module: 2, level: 3 }. */
export function parseBin(raw: string | null | undefined): { code: string; module: number | null; level: number | null } | null {
  const s = String(raw ?? "").toUpperCase().trim();
  const m = s.match(/^([A-Z]{1,6})(?=[\s\-._/\d]|$)[\s\-._/]*(\d{1,3})?(?:[\s\-._/]+(\d{1,2}))?/);
  if (!m) return null;
  return { code: m[1], module: m[2] ? Number(m[2]) : null, level: m[3] ? Number(m[3]) : null };
}

/** Which rack and section a bin falls in. Bins that don't match any rack return null. */
export function locateBin(bin: string | null | undefined, racks: Rack[]): Spot | null {
  if (!bin) return null;
  const p = parseBin(bin);
  const flat = normCode(bin);
  let rack = p ? racks.find((r) => r.code === p.code) : undefined;
  let module = p?.module ?? null, level = p?.level ?? null;
  if (!rack) {
    // Codes with digits ("R1") or bins like "PASILLO3-2": the longest rack code the bin starts with.
    rack = [...racks].sort((a, b) => b.code.length - a.code.length).find((r) => r.code && flat.startsWith(r.code));
    if (rack) {
      const rest = String(bin).toUpperCase().replace(/\s+/g, "").slice(rack.code.length).match(/(\d{1,3})(?:\D+(\d{1,2}))?/);
      module = rest ? Number(rest[1]) : null; level = rest?.[2] ? Number(rest[2]) : null;
    }
  }
  if (!rack) return null;
  return { rackId: rack.id, module: module ? clamp(module, 1, rack.modules) : 1, level: level ? clamp(level, 1, rack.levels) : undefined };
}

export const horizontal = (r: { w: number; h: number }) => r.w >= r.h;

/** Rectangle of one section of a rack, in meters. */
export function moduleRect(r: Rack, module: number) {
  const i = clamp(module, 1, r.modules) - 1;
  if (horizontal(r)) { const s = r.w / r.modules; return { x: r.x + i * s, y: r.y, w: s, h: r.h }; }
  const s = r.h / r.modules; return { x: r.x, y: r.y + i * s, w: r.w, h: s };
}

/** Center of a spot, in meters. A rack section: the aisle side, where a person stands to pick. */
export function spotPoint(layout: Layout, spot: Spot | null | undefined): { x: number; y: number } {
  const els = layout.elements;
  if (spot?.rackId) {
    const r = els.find((e): e is Rack => e.kind === "rack" && e.id === spot.rackId);
    if (r) {
      const m = moduleRect(r, spot.module ?? 1);
      const gap = 0.6;
      return horizontal(r)
        ? { x: m.x + m.w / 2, y: clamp(r.y + r.h + gap, 0, layout.depthM) }
        : { x: clamp(r.x + r.w + gap, 0, layout.widthM), y: m.y + m.h / 2 };
    }
  }
  const z = zoneFor(layout, spot?.zone ?? "oficina");
  if (z) return { x: z.x + z.w / 2, y: z.y + z.h / 2 };
  return { x: layout.widthM / 2, y: layout.depthM / 2 };
}

/** The zone for an activity; falls back to the office, then to any zone. */
export function zoneFor(layout: Layout, role: ZoneRole): Zone | undefined {
  const zs = layout.elements.filter((e): e is Zone => e.kind === "zona");
  return zs.find((z) => z.role === role) ?? zs.find((z) => z.role === "oficina") ?? zs[0];
}

export const newId = () => Math.random().toString(36).slice(2, 10);

/** Validates a plan sent from the editor. Throws a message in Spanish when something can't be saved. */
export function cleanLayout(raw: unknown): Layout {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const widthM = r2(clamp(numOr(o.widthM, 30), LIMITS.minSide, LIMITS.maxSide));
  const depthM = r2(clamp(numOr(o.depthM, 20), LIMITS.minSide, LIMITS.maxSide));
  const list = Array.isArray(o.elements) ? o.elements : [];
  if (list.length > LIMITS.maxElements) throw new Error(`El plano admite hasta ${LIMITS.maxElements} elementos.`);
  const seenIds = new Set<string>(), seenCodes = new Set<string>();
  const elements: El[] = [];
  for (const it of list) {
    const e = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    let id = String(e.id ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20);
    if (!id || seenIds.has(id)) id = newId();
    seenIds.add(id);
    const w = r2(clamp(numOr(e.w, 1), 0.5, widthM)), h = r2(clamp(numOr(e.h, 1), 0.5, depthM));
    const x = r2(clamp(numOr(e.x, 0), 0, widthM - w)), y = r2(clamp(numOr(e.y, 0), 0, depthM - h));
    if (e.kind === "rack") {
      const code = normCode(e.code);
      if (!code) throw new Error("Cada estantería necesita una letra o código (por ejemplo A).");
      if (seenCodes.has(code)) throw new Error(`Hay dos estanterías con el código ${code}: cada una debe tener el suyo.`);
      seenCodes.add(code);
      elements.push({
        id, kind: "rack", code, x, y, w, h,
        modules: Math.round(clamp(numOr(e.modules, 4), 1, LIMITS.maxModules)),
        levels: Math.round(clamp(numOr(e.levels, 3), 1, LIMITS.maxLevels)),
        heightM: r2(clamp(numOr(e.heightM, 2.5), 0.5, LIMITS.maxHeight)),
      });
    } else {
      const role = (ZONE_ROLES as readonly string[]).includes(String(e.role)) ? (e.role as ZoneRole) : "otro";
      const label = String(e.label ?? "").replace(/\s+/g, " ").trim().slice(0, 30) || ZONE_LABEL[role];
      elements.push({ id, kind: "zona", role, label, x, y, w, h });
    }
  }
  return { widthM, depthM, elements };
}

/**
 * A first plan made from the bins already in use: one rack per letter, in rows with 3 m aisles, plus the
 * work zones. The administrator then moves things to match the real warehouse.
 */
export function autoLayout(bins: string[]): Layout {
  const byCode = new Map<string, number>();
  for (const b of bins) {
    const p = parseBin(b);
    if (!p || p.module == null) continue; // only bins that name a section ("A-3") make a rack
    byCode.set(p.code, Math.max(byCode.get(p.code) ?? 0, p.module ?? 1));
  }
  const codes = [...byCode.keys()].sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
  if (codes.length === 0) codes.push("A", "B", "C", "D");
  const modW = 1.2, depth = 1.1, aisle = 3, margin = 2;
  const modulesOf = (c: string) => clamp(Math.max(byCode.get(c) ?? 0, 6), 1, LIMITS.maxModules);
  const longest = Math.max(...codes.map((c) => modulesOf(c) * modW));
  const widthM = r2(Math.max(24, longest + margin * 2 + 8));
  const zoneH = 5;
  const rows = codes.length;
  const depthM = r2(Math.max(18, margin + rows * (depth + aisle) + zoneH + margin));
  const elements: El[] = codes.map((code, i) => ({
    id: "r-" + code, kind: "rack", code, x: margin, y: r2(margin + i * (depth + aisle)), w: r2(modulesOf(code) * modW), h: depth,
    modules: modulesOf(code), levels: 3, heightM: 2.5,
  }));
  const zy = r2(depthM - margin - zoneH + 1), zw = r2((widthM - margin * 2 - 3) / 3);
  elements.push(
    { id: "z-recepcion", kind: "zona", role: "recepcion", label: "Recepción", x: margin, y: zy, w: zw, h: zoneH - 1 },
    { id: "z-devoluciones", kind: "zona", role: "devoluciones", label: "Devoluciones", x: r2(margin + zw + 1.5), y: zy, w: zw, h: zoneH - 1 },
    { id: "z-despacho", kind: "zona", role: "despacho", label: "Despacho", x: r2(margin + (zw + 1.5) * 2), y: zy, w: zw, h: zoneH - 1 },
    { id: "z-oficina", kind: "zona", role: "oficina", label: "Oficina", x: r2(widthM - margin - 6), y: margin, w: 6, h: 4 },
  );
  // The office must not cover a rack: if the racks reach it, move it under them on the right.
  const office = elements[elements.length - 1];
  if (elements.some((e) => e.kind === "rack" && e.x + e.w > office.x && e.y < office.y + office.h)) office.x = r2(widthM - 6 - 0.5);
  return cleanLayout({ widthM, depthM, elements });
}
