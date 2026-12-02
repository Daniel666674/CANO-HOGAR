export type SP = Promise<Record<string, string | string[] | undefined>>;
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
export const numParam = (v: string | string[] | undefined) => {
  const s = one(v); if (!s) return undefined;
  const n = Number(s); return Number.isFinite(n) ? n : undefined;
};
export const msg = (path: string, kind: "ok" | "error", text: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(text)}`;
