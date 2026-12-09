// Nexus metrics: token check and the shape of the answer (reads only).
import assert from "node:assert/strict";
import { nexusMetrics, tokenOk } from "../src/lib/nexus";

const A = "a".repeat(40), B = "b".repeat(48);
assert.equal(tokenOk(`Bearer ${A}`, A), true, "right token");
assert.equal(tokenOk(`Bearer ${A}x`, A), false, "wrong token");
assert.equal(tokenOk(`Bearer ${A}`, ""), false, "closed without a configured token");
assert.equal(tokenOk(`Bearer ${A}`, undefined), false, "closed when the variable is missing");
assert.equal(tokenOk(null, A), false, "no header");
assert.equal(tokenOk(A, A), false, "missing Bearer");
assert.equal(tokenOk(`Bearer ${B}`, `${A}, ${B}`), true, "rotation: new token");
assert.equal(tokenOk(`Bearer ${A}`, `${A},${B}`), true, "rotation: old token still works");
assert.equal(tokenOk("Bearer short", "short"), false, "tokens under 32 characters are ignored");

async function main() {
const t0 = Date.now();
const m = await nexusMetrics();
assert.equal(m.periodLabel, "Este mes");
for (const k of ["revenueCents", "ordersCount", "unitsSold", "stockLevel", "lowStockCount"] as const) {
  assert.equal(typeof m[k], "number", k);
  assert.ok(m[k] >= 0, `${k} >= 0`);
}
assert.ok(Number.isInteger(m.revenueCents) && Number.isInteger(m.ordersCount) && Number.isInteger(m.lowStockCount));
assert.ok(Array.isArray(m.topProducts) && m.topProducts.length <= 10);
for (const p of m.topProducts) assert.deepEqual(Object.keys(p).sort(), ["name", "units"]);
assert.ok(JSON.stringify(m).length < 100_000, "under 100 KB");
assert.ok(Date.now() - t0 < 10_000, "under 10 s");
console.log("nexus OK", m);
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
