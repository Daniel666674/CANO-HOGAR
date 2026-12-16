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

/**
 * Sends a PDF (or a photo, when `mime` is an image) as a WhatsApp document. It is uploaded to Meta first (no public link to our data),
 * then sent by its media id. WhatsApp accepts documents up to 100 MB; ours are a few KB.
 */
export async function sendDocument(to: string, bytes: Uint8Array, filename: string, caption?: string, mime = "application/pdf") {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([Buffer.from(bytes)], { type: mime }), filename);
  const up = await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/media`, {
    method: "POST", headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` }, body: form,
  });
  if (!up.ok) throw new Error(`WhatsApp media ${up.status}: ${(await up.text()).slice(0, 300)}`);
  const { id } = (await up.json()) as { id?: string };
  if (!id) throw new Error("WhatsApp no devolvió el id del documento");
  const cap = caption ? { caption: caption.slice(0, 1000) } : {};
  // A photo goes as a photo (shown in the chat), anything else as a file.
  if (mime.startsWith("image/")) await graph({ messaging_product: "whatsapp", to, type: "image", image: { id, ...cap } });
  else await graph({ messaging_product: "whatsapp", to, type: "document", document: { id, filename, ...cap } });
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

export interface WaMessage { id: string; from: string; type: string; text: string | null; name: string | null; media: { id: string; mime: string | null; filename?: string | null } | null }

/** Image types Claude can read. */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/** Claude takes images up to 5 MB once encoded; WhatsApp photos are usually far smaller. */
const MAX_IMAGE_BYTES = 3_700_000;

/**
 * Downloads a photo someone sent (Meta gives a media id, then a private URL that needs the token).
 * Returns it in base64, or why it could not be used. Nothing is stored.
 */
export async function downloadImage(mediaId: string): Promise<{ ok: true; data: string; mediaType: ImageType } | { ok: false; why: string }> {
  const auth = { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const meta = await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: auth });
  if (!meta.ok) return { ok: false, why: `WhatsApp media ${meta.status}` };
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  const type = (info.mime_type ?? "").split(";")[0].trim().toLowerCase();
  if (!info.url) return { ok: false, why: "sin enlace de descarga" };
  if (!(IMAGE_TYPES as readonly string[]).includes(type)) return { ok: false, why: `tipo ${type || "desconocido"}` };
  if (info.file_size && info.file_size > MAX_IMAGE_BYTES) return { ok: false, why: "muy pesada" };
  const res = await fetch(info.url, { headers: auth });
  if (!res.ok) return { ok: false, why: `descarga ${res.status}` };
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) return { ok: false, why: "muy pesada" };
  return { ok: true, data: buf.toString("base64"), mediaType: type as ImageType };
}

/**
 * Downloads any file someone sent (photo or PDF). Returns the bytes, or why it could not be used. Nothing is stored here.
 */
export async function downloadMedia(mediaId: string, maxBytes = 8_000_000): Promise<{ ok: true; data: Buffer; mime: string } | { ok: false; why: string }> {
  const auth = { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const meta = await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: auth });
  if (!meta.ok) return { ok: false, why: `WhatsApp media ${meta.status}` };
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  if (!info.url) return { ok: false, why: "sin enlace de descarga" };
  if (info.file_size && info.file_size > maxBytes) return { ok: false, why: "muy pesado" };
  const res = await fetch(info.url, { headers: auth });
  if (!res.ok) return { ok: false, why: `descarga ${res.status}` };
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) return { ok: false, why: "muy pesado" };
  return { ok: true, data: buf, mime: (info.mime_type ?? "").split(";")[0].trim().toLowerCase() };
}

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
        let media: WaMessage["media"] = null;
        if (type === "image") {
          const img = m.image as { id?: string; mime_type?: string; caption?: string } | undefined;
          if (img?.id) media = { id: String(img.id), mime: img.mime_type ?? null };
          text = img?.caption?.trim() || null;
        } else if (type === "document") {
          const d = m.document as { id?: string; mime_type?: string; caption?: string; filename?: string } | undefined;
          if (d?.id) media = { id: String(d.id), mime: d.mime_type ?? null, filename: d.filename ?? null };
          text = d?.caption?.trim() || null;
        } else if (type === "text") text = String((m.text as { body?: string })?.body ?? "");
        else if (type === "button") text = String((m.button as { text?: string })?.text ?? "");
        else if (type === "interactive") {
          const i = m.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } };
          text = i?.button_reply?.title ?? i?.list_reply?.title ?? null;
        }
        out.push({ id: String(m.id ?? ""), from, type, text, media, name: contacts.find((x) => x.wa_id === from)?.profile?.name ?? null });
      }
    }
  }
  return out;
}
