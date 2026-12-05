// Light / dark look, chosen per device (cookie). "auto" follows the phone or computer.
export const THEME_COOKIE = "cano_theme";
export type Theme = "auto" | "light" | "dark";
export const THEMES: [Theme, string][] = [["auto", "Automático (como el dispositivo)"], ["light", "Claro"], ["dark", "Oscuro"]];
export const themeOf = (v?: string): Theme => (v === "light" || v === "dark" ? v : "auto");
