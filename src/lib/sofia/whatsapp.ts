// WhatsApp Cloud API (Meta): verify incoming webhooks and send Sofía's replies.
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import type { SofiaUser } from "@/lib/sofia/tools";

const GRAPH = "https://graph.facebook.com/v21.0";

export const whatsappConfigured = () =>
  !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_APP_SECRET && process.env.WHATSAPP_VERIFY_TOKEN);

/** Meta signs every POST with the app secret (X-Hub-Signature-256: sha256=<hex>). */
export function verifySignature(raw: string, header: string | null, secret = process.env.WHATSAPP_APP_SECRET) {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(raw, "utf8").digest("hex"));
  const got = Buffer.from(header.slice(7));
  return want.length === got.length && timingSafeEqual(want, got);
}

async function graph(body: unknown) {
  const res = await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`WhatsApp ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/** WhatsApp allows 4096 characters per text message: longer replies go in parts. */
export async function sendText(to: string, text: string) {
  for (let i = 0; i < text.length; i += 4000) {
    await graph({ messaging_product: "whatsapp", to, type: "text", text: { body: text.slice(i, i + 4000), preview_url: false } });
  }
}

/**
 * An approved template: the only way to write first to someone outside WhatsApp's 24-hour window.
 * Parameters cannot have line breaks or tabs, so they are flattened.
 */
export async function sendTemplate(to: string, name: string, lang: string, params: string[]) {
  const clean = params.map((p) => p.replace(/[\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 200) || "-");
  await graph({
    messaging_product: "whatsapp", to, type: "template",
    template: { name, language: { code: lang }, components: clean.length ? [{ type: "body", parameters: clean.map((text) => ({ type: "text", text })) }] : [] },
  });
}

/** Blue ticks + "escribiendo…" while Sofía thinks. Best effort. */
export async function markRead(messageId: string) {
  try {
    await graph({ messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } });
  } catch { /* not important */ }
}

/** The active user whose phone is this WhatsApp number (digits with country code), or null. */
export async function userByPhone(phone: string): Promise<SofiaUser | null> {
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role, locationId: users.locationId, enabled: users.sofiaEnabled })
    .from(users).where(and(eq(users.phone, phone), eq(users.active, true)));
  return u ?? null;
}

export interface WaMessage { id: string; from: string; type: string; text: string | null; name: string | null }

/** Pulls the messages out of a webhook payload (status updates — sent, delivered, read — are ignored). */
export function parseWebhook(body: unknown): WaMessage[] {
  const out: WaMessage[] = [];
  const entries = (body as { entry?: { changes?: { value?: Record<string, unknown> }[] }[] })?.entry ?? [];
  for (const e of entries) {
    for (const c of e.changes ?? []) {
      const v = c.value ?? {};
      const contacts = (v.contacts as { wa_id: string; profile?: { name?: string } }[] | undefined) ?? [];
      for (const m of (v.messages as Record<string, unknown>[] | undefined) ?? []) {
        const from = String(m.from ?? "");
        const type = String(m.type ?? "");
        let text: string | null = null;
        if (type === "text") text = String((m.text as { body?: string })?.body ?? "");
        else if (type === "button") text = String((m.button as { text?: string })?.text ?? "");
        else if (type === "interactive") {
          const i = m.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } };
          text = i?.button_reply?.title ?? i?.list_reply?.title ?? null;
        }
        out.push({ id: String(m.id ?? ""), from, type, text, name: contacts.find((x) => x.wa_id === from)?.profile?.name ?? null });
      }
    }
  }
  return out;
}
