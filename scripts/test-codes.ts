// Barcode rules: typed-code validation, clashes, packs (boxes, bales, rolls) and the label print list.
import assert from "node:assert/strict";
import { db, sql } from "../src/db";
import { locations, products } from "../src/db/schema";
import { addPack, assertCodeFree, codeOwner, codeProblem, packLabel, packsOf, resolveCode, setPackActive, activePacks } from "../src/lib/codes";
import { gtinCheck } from "../src/lib/code-check";
import { findByCode, importProducts } from "../src/lib/inventory";
import { isInternalBarcode, isValidEan13 } from "../src/lib/internal-barcode";
import { decodeItems, encodeItems, labelsFor, MAX_LABELS } from "../src/lib/labels";

async function main() {
  /* ── Typed codes ── */
  assert.equal(gtinCheck("400638133393"), 1);
  assert.equal(codeProblem("4006381333931"), null, "valid EAN-13");
  assert.match(codeProblem("4006381333932") ?? "", /dígito mal/, "wrong EAN-13 check digit is rejected");
  assert.match(codeProblem("4006381333932") ?? "", /debería ser 1 \(4006381333931\)/, "message gives the right digit");
  assert.equal(codeProblem("2900000000018"), null, "internal code is valid");
  assert.equal(codeProblem("96385074"), null, "valid EAN-8");
  assert.ok(codeProblem("96385075"), "bad EAN-8");
  assert.equal(codeProblem("036000291452"), null, "valid UPC-A");
  assert.equal(codeProblem("1435249020"), null, "10 digits is not a GTIN: accepted as Code 128");
  assert.equal(codeProblem("TOA-500"), null, "letters are fine (Code 128)");
  assert.ok(codeProblem(""), "empty");
  assert.ok(codeProblem("ab cd"), "spaces are not allowed");
  assert.ok(codeProblem("ñandú"), "accents are not allowed");
  assert.ok(codeProblem("x".repeat(49)), "too long");
  console.log("code validation OK");

  /* ── Owners and clashes ── */
  const tag = Date.now().toString().slice(-7);
  const [toalla] = await db.insert(products).values({ sku: "CC-T" + tag, name: "Toallón cc", unit: "und", barcode: "CCT" + tag }).returning();
  const [tela] = await db.insert(products).values({ sku: "CC-M" + tag, name: "Tela cc", unit: "m", barcode: "CCM" + tag }).returning();
  assert.equal((await codeOwner("CCT" + tag))?.productId, toalla.id);
  assert.equal(await codeOwner("CCT" + tag, { productId: toalla.id }), null, "own record is ignored");
  assert.equal((await codeOwner("cc-m" + tag))?.kind, "sku", "SKU match ignores case");
  await assert.rejects(assertCodeFree("CCT" + tag, { productId: tela.id }), /ya lo usa «Toallón cc»/);
  await assert.rejects(assertCodeFree("CC-M" + tag, { productId: toalla.id }), /es el SKU de «Tela cc»/);
  await assertCodeFree("CC-M" + tag, { productId: tela.id }); // a product may use its own SKU as barcode
  await assert.rejects(assertCodeFree("7709123400009"), /dígito mal/);
  console.log("code owners OK");

  /* ── Packs ── */
  const box = await addPack({ productId: toalla.id, name: "Caja", qty: 24 });
  assert.ok(isInternalBarcode(box.barcode) && isValidEan13(box.barcode), "blank code gets an internal EAN-13");
  const roll = await addPack({ productId: tela.id, name: "Rollo", qty: 52.5, barcode: "CCR" + tag });
  await assert.rejects(addPack({ productId: toalla.id, name: "Caja", qty: 2.5 }), /entera/);
  await assert.rejects(addPack({ productId: toalla.id, name: "Caja", qty: 1 }), /mismo producto/);
  await assert.rejects(addPack({ productId: toalla.id, name: "Paquete", qty: 24 }), /ya tiene un empaque de 24 und \(Caja\)/, "no two active packs of the same size");
  await assert.rejects(addPack({ productId: toalla.id, name: "Caja", qty: 0 }), /mayor que cero/);
  await assert.rejects(addPack({ productId: toalla.id, name: " ", qty: 12 }), /nombre/);
  await assert.rejects(addPack({ productId: toalla.id, name: "Bulto", qty: 12, barcode: "CCT" + tag }), /ya lo usa/, "pack cannot reuse a product code");
  await assert.rejects(addPack({ productId: tela.id, name: "Rollo", qty: 10, barcode: "CCR" + tag }), /ya lo usa «Tela cc · Rollo × 52,5»/, "nor another pack's code");
  await assert.rejects(assertCodeFree(box.barcode, { productId: tela.id }), /Caja × 24/, "a product cannot take a pack's code");

  assert.deepEqual(await resolveCode(box.barcode), { productId: toalla.id, qty: 24, pack: { id: box.id, name: "Caja", qty: 24 } });
  assert.deepEqual(await resolveCode("CCT" + tag), { productId: toalla.id, qty: 1, pack: null });
  assert.equal((await resolveCode("ccr" + tag)), null, "pack codes match exactly");
  assert.equal((await resolveCode("CCR" + tag))?.qty, 52.5);
  assert.equal(await findByCode(box.barcode), toalla.id, "Escáner finds the product from a box code");
  assert.equal(packLabel(box, "und"), "Caja × 24");
  assert.equal(packLabel(roll, "m"), "Rollo × 52,5 m");
  assert.ok((await activePacks()).some((k) => k.id === box.id));

  await setPackActive(box.id, false);
  assert.equal(await resolveCode(box.barcode), null, "an inactive pack stops counting");
  assert.ok(!(await activePacks()).some((k) => k.id === box.id));
  await assert.rejects(addPack({ productId: toalla.id, name: "Caja", qty: 12, barcode: box.barcode }), /ya lo usa/, "an inactive pack keeps its code (labels may still be on boxes)");
  await setPackActive(box.id, true);
  assert.deepEqual((await packsOf(toalla.id)).map((k) => k.qty), [24]);

  // Import: a typed code that is a pack's code, or a bad EAN, is reported per row.
  const [loc] = await db.insert(locations).values({ name: "CC" + tag }).returning();
  const imp = await importProducts([["sku", "nombre", "barcode"], ["CC-I1" + tag, "Imp 1", box.barcode], ["CC-I2" + tag, "Imp 2", "7709123400009"]], loc.id);
  assert.equal(imp.created, 0);
  assert.ok(JSON.stringify(imp).match(/Caja|empaque|ya lo usa/), "import reports a pack-code clash");
  assert.ok(JSON.stringify(imp).match(/dígito mal/), "import reports a bad check digit");
  console.log("packs OK");

  /* ── Label print list ── */
  assert.equal(encodeItems([{ kind: "p", id: 12, n: 24 }, { kind: "k", id: 3, n: 2 }, { kind: "p", id: 9, n: 0 }]), "p12x24,k3x2");
  assert.deepEqual(decodeItems("p12x24,k3x2"), [{ kind: "p", id: 12, n: 24 }, { kind: "k", id: 3, n: 2 }]);
  assert.deepEqual(decodeItems("p12x1,p12x5"), [{ kind: "p", id: 12, n: 5 }], "duplicates: last wins");
  assert.deepEqual(decodeItems("x1,p-1x2,pAx2,p1x0,<script>,p1x99999"), [], "junk is ignored");
  assert.equal(decodeItems("p1x5000")[0]?.n ?? MAX_LABELS, MAX_LABELS);
  assert.deepEqual(decodeItems(undefined), []);
  assert.equal(labelsFor(351, true), 351);
  assert.equal(labelsFor(3.2, true), 4);
  assert.equal(labelsFor(87.5, false), 1, "meters: one label per product");
  assert.equal(labelsFor(0, false), 0);
  assert.equal(labelsFor(5000, true), MAX_LABELS);
  console.log("label list OK");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
