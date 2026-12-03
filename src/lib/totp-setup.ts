// QR image and manual key shown while a user sets up two-step verification (server only, not an action).
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { db } from "@/db";
import { users } from "@/db/schema";
import { openSecret, otpauthUrl } from "@/lib/totp";

export async function totpSetupData(userId: number) {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  if (!row?.totpSecret || row.totpEnabled) return null;
  const secret = openSecret(row.totpSecret);
  const svg = await QRCode.toString(otpauthUrl(secret, row.username), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { svg, key: secret.replace(/(.{4})/g, "$1 ").trim() };
}
