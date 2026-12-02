// Runs committed SQL migrations and makes sure a default location exists.
// Called before `next build`. Skipped when there is no database configured.
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { locations } from "../src/db/schema";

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
  if (existing.length === 0) await db.insert(locations).values({ name: "Principal" });
  await sql.end();
  console.log("Migrations applied");
}
main().catch((e) => { console.error(e); process.exit(1); });
