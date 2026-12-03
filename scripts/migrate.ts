// Runs committed SQL migrations, makes sure a default warehouse exists and creates the first administrator.
// Called before `next build`. Skipped when there is no database configured.
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { locations, users } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) {
    // On Vercel a missing database is a deployment error, not something to skip.
    if (process.env.VERCEL) throw new Error("No DATABASE_URL / POSTGRES_URL found: connect a database to this project.");
    console.log("DATABASE_URL not set: skipping migrations");
    return;
  }
  const sql = postgres(url, { max: 1 });
  const db = drizzle(sql);
  await migrate(db, { migrationsFolder: "./drizzle" });
  const existing = await db.select().from(locations).limit(1);
  if (existing.length === 0) await db.insert(locations).values({ name: "Bodega Medellín" });
  // First administrator: user "admin" with the password in APP_PASSWORD. They must replace it at the first sign-in.
  const anyUser = await db.select({ id: users.id }).from(users).limit(1);
  if (anyUser.length === 0) {
    const pw = process.env.APP_PASSWORD;
    if (pw) {
      await db.insert(users).values({ name: "Administrador", username: "admin", role: "admin", passwordHash: hashPassword(pw), mustChangePassword: true });
      console.log("Created first administrator: admin");
    } else console.warn("No users and no APP_PASSWORD: create an administrator to sign in.");
  }
  await sql.end();
  console.log("Migrations applied");
}
main().catch((e) => { console.error(e); process.exit(1); });
