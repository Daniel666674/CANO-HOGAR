// Configuración: defaults, reading what people type, saving only real changes, history, and old callers.
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { appSettings, settingChanges, users } from "../src/db/schema";
import { DEFS, decode, getAllSettings, keysOf, parse, saveGroup, saveSettings, SettingError, show, type SettingKey } from "../src/lib/settings";
import { getSettings, setSetting } from "../src/lib/control";
import { InventoryError } from "../src/lib/inventory";

async function main() {
  const keys = Object.keys(DEFS) as SettingKey[];
  // Keep whatever this database had and put it back at the end.
  const before = await db.select().from(appSettings).where(inArray(appSettings.key, keys));
  await db.delete(appSettings).where(inArray(appSettings.key, keys));
  const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
  const lastChange = (await db.select({ id: settingChanges.id }).from(settingChanges).orderBy(settingChanges.id)).at(-1)?.id ?? 0;

  try {
    /* ── Defaults and broken values ── */
    const s0 = await getAllSettings();
    for (const k of keys) assert.equal(s0[k], DEFS[k].def, `default of ${k}`);
    assert.equal(decode("safety_days", "abc"), 15, "garbage falls back to the default");
    assert.equal(decode("session_days", "99"), 7, "out of range falls back to the default");
    assert.equal(decode("passkeys_enabled", "0"), false);
    assert.equal(decode("company_name", ""), "", "text is kept as typed");
    console.log("defaults OK");

    /* ── Reading the form ── */
    assert.equal(parse("adjust_approval_pesos", "$ 1.250.000"), 1_250_000, "pesos typed the Colombian way");
    assert.equal(parse("adjust_approval_pesos", "750000"), 750_000);
    assert.equal(parse("recount_pct", "7,5"), 7.5, "decimal comma");
    assert.equal(parse("passkeys_enabled", "on"), true);
    assert.equal(parse("passkeys_enabled", null), false, "an unchecked box is not sent");
    assert.equal(parse("company_city", "  Medellín   Antioquia "), "Medellín Antioquia", "extra spaces removed");
    assert.equal(parse("payment_info", "Línea 1\r\nLínea 2"), "Línea 1\nLínea 2", "long text keeps line breaks");
    assert.throws(() => parse("company_name", "  "), SettingError, "name can't be empty");
    assert.throws(() => parse("safety_days", "2.5"), SettingError, "days are whole numbers");
    assert.throws(() => parse("session_days", "45"), /máximo 30/);
    assert.throws(() => parse("recount_pct", "-1"), /al menos 0/);
    assert.throws(() => parse("cover_days", ""), SettingError, "a number is required");
    assert.throws(() => parse("company_nit", "x".repeat(31)), /máximo 30 caracteres/);
    console.log("parse OK");

    /* ── Saving: only real changes, with history ── */
    assert.equal(await saveSettings({ safety_days: 15 }, admin.id), 0, "saving the default changes nothing");
    assert.equal(await saveSettings({ safety_days: 20, cover_days: 60, company_nit: "900123456-7" }, admin.id), 2);
    assert.equal(await saveSettings({ safety_days: 20 }, admin.id), 0, "same value again: nothing");
    const s1 = await getAllSettings();
    assert.equal(s1.safety_days, 20); assert.equal(s1.company_nit, "900123456-7"); assert.equal(s1.cover_days, 60);
    const hist = await db.select().from(settingChanges).where(inArray(settingChanges.key, ["safety_days", "company_nit", "cover_days"]));
    const mine = hist.filter((h) => h.id > lastChange);
    assert.equal(mine.length, 2, "two changes written to the history");
    const sd = mine.find((h) => h.key === "safety_days")!;
    assert.equal(sd.oldValue, "15", "history keeps the value it had (the default)");
    assert.equal(sd.newValue, "20"); assert.equal(sd.userId, admin.id);
    console.log("save + history OK");

    /* ── A whole section from the form ── */
    const f = new FormData();
    for (const k of keysOf("seguridad")) if (k !== "passkeys_enabled") f.set(k, k === "session_days" ? "14" : "on");
    assert.equal(await saveGroup("seguridad", f, admin.id), 3, "switch off (not sent), switch on, days");
    const s2 = await getAllSettings();
    assert.equal(s2.passkeys_enabled, false); assert.equal(s2.require_2fa_admin, true); assert.equal(s2.session_days, 14);
    const bad = new FormData(); bad.set("session_days", "0");
    await assert.rejects(saveGroup("seguridad", bad, admin.id), SettingError, "a bad value in a section saves nothing");
    assert.equal((await getAllSettings()).session_days, 14);
    console.log("save group OK");

    /* ── Old callers (Ajustes y mermas, Por reponer) still work ── */
    await setSetting("recount_pct", 12.5, admin.id);
    assert.equal((await getSettings()).recount_pct, 12.5);
    await assert.rejects(setSetting("recount_pct", 150, admin.id), InventoryError);
    console.log("control settings OK");

    /* ── How values read in the history ── */
    assert.equal(show("passkeys_enabled", "1"), "Sí");
    assert.equal(show("adjust_approval_pesos", "500000"), "$ 500.000");
    assert.equal(show("recount_pct", "7.5"), "7,5 %");
    assert.equal(show("company_nit", ""), "(vacío)");
    console.log("history labels OK");
  } finally {
    await db.delete(appSettings).where(inArray(appSettings.key, keys));
    if (before.length) await db.insert(appSettings).values(before);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
