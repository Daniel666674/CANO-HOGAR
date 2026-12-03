// Sign-in security: password rules, two-step codes, signed tokens and lockouts. Run with `npm test`.
import assert from "node:assert/strict";
import { db, sql } from "../src/db";
import { loginEvents } from "../src/db/schema";
import { passwordProblem, verifyPassword, hashPassword, DUMMY_HASH } from "../src/lib/password";
import { base32, codeAt, openSecret, sealSecret, unbase32, verifyCode, newSecret } from "../src/lib/totp";
import { makePendingToken, makeSessionToken, readPending, readSession } from "../src/lib/auth";
import { loginBlocked, MAX_PER_USER, MAX_PER_IP } from "../src/lib/security";

async function main() {
  // password rules
  assert.match(passwordProblem("corta")!, /al menos 10/);
  assert.match(passwordProblem("contraseña")!, /común/);
  assert.match(passwordProblem("aaaaaaaaaaaa")!, /pocos caracteres/);
  assert.match(passwordProblem("1234567890ab")!, /secuencias/);
  assert.match(passwordProblem("jesuscoy2026!", { username: "jesus", name: "Jesús Coy" })!, /nombre/);
  assert.equal(passwordProblem("cobijas azules en bodega 7", { username: "jesus", name: "Jesús Coy" }), null);
  assert.equal(verifyPassword("x".repeat(500), hashPassword("x".repeat(500))), false, "over-long passwords are refused");
  assert.equal(verifyPassword("anything", DUMMY_HASH), false);

  // TOTP: RFC 6238 test vectors (SHA-1, secret "12345678901234567890")
  const rfc = base32(Buffer.from("12345678901234567890"));
  assert.equal(rfc, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(unbase32(rfc).toString(), "12345678901234567890");
  assert.equal(codeAt(rfc, Math.floor(59 / 30)), "287082");
  assert.equal(codeAt(rfc, Math.floor(1111111109 / 30)), "081804");
  assert.equal(codeAt(rfc, Math.floor(2000000000 / 30)), "279037");
  const now = 1_800_000_000_000, step = Math.floor(now / 30000);
  assert.equal(verifyCode(rfc, codeAt(rfc, step), null, now), step);
  assert.equal(verifyCode(rfc, codeAt(rfc, step - 1), null, now), step - 1, "30 s of clock drift allowed");
  assert.equal(verifyCode(rfc, codeAt(rfc, step - 3), null, now), null, "old codes rejected");
  assert.equal(verifyCode(rfc, codeAt(rfc, step), step, now), null, "a code works only once");
  assert.equal(verifyCode(rfc, "12345", null, now), null);
  const s = newSecret();
  const sealed = sealSecret(s);
  assert.ok(!sealed.includes(s), "secret is stored encrypted");
  assert.equal(openSecret(sealed), s);
  assert.throws(() => openSecret(sealed.slice(0, -4) + "AAAA"), "tampered secret fails");

  // tokens
  const tok = await makeSessionToken({ uid: 7, name: "X", role: "bodega", sv: 3, mc: true });
  const sess = await readSession(tok);
  assert.deepEqual([sess?.uid, sess?.sv, sess?.mc], [7, 3, true]);
  const pend = await makePendingToken({ uid: 7, sv: 3 });
  assert.equal(await readSession(pend), null, "a half-finished (2FA pending) login is not a session");
  assert.equal((await readPending(pend))?.uid, 7);
  assert.equal(await readPending(tok), null);

  // lockout: 5 failures for a username, 30 from one network
  const tag = Date.now().toString();
  const user = "lock" + tag, ip = "10.9." + (Number(tag) % 250) + ".1";
  assert.equal(await loginBlocked(user, ip), 0);
  await db.insert(loginEvents).values(Array.from({ length: MAX_PER_USER - 1 }, () => ({ username: user, event: "bad_password", ip })));
  assert.equal(await loginBlocked(user, ip), 0);
  await db.insert(loginEvents).values({ username: user, event: "bad_code", ip });
  assert.ok((await loginBlocked(user, ip)) > 0, "blocked after 5 failures");
  assert.ok((await loginBlocked(user, ip)) <= 15);
  await db.insert(loginEvents).values({ username: user, event: "unlocked" });
  assert.equal(await loginBlocked(user, ip), 0, "admin unlock clears it");
  await db.insert(loginEvents).values({ username: user, event: "bad_password", ip, at: new Date(Date.now() - 20 * 60e3) });
  assert.equal(await loginBlocked(user, ip), 0, "old failures don't count");
  const ip2 = "10.8." + (Number(tag) % 250) + ".2";
  await db.insert(loginEvents).values(Array.from({ length: MAX_PER_IP }, (_, i) => ({ username: `spray${i}-${tag}`, event: "bad_password", ip: ip2 })));
  assert.ok((await loginBlocked("someone-else", ip2)) > 0, "password spraying from one network is blocked");
  assert.equal(await loginBlocked("someone-else", "10.7.0.1"), 0);

  console.log("security: ok");
  await sql.end();
}
main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
