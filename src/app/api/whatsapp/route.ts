import { after, NextResponse } from "next/server";
import { handleIncoming } from "@/lib/sofia/agent";
import type { Attachment } from "@/lib/sofia/tools";
import { isOffice, OFFICE_NAME } from "@/lib/shipment-files";
import { downloadImage, downloadMedia, markRead, parseWebhook, sendDocument, sendText, userByPhone, verifySignature, type ImageType } from "@/lib/sofia/whatsapp";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Meta checks the webhook once when it is set up: it must echo hub.challenge if the verify token matches. */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && u.searchParams.get("hub.mode") === "subscribe" && u.searchParams.get("hub.verify_token") === token) {
    return new NextResponse(u.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("No autorizado", { status: 403 });
}

/**
 * Every incoming WhatsApp message. Answers Meta right away (it retries if we take long) and does the work after:
 * look up who is writing, let Sofía handle it, send the reply. Duplicates are ignored by message id.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"))) return new NextResponse("Firma inválida", { status: 401 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return new NextResponse("JSON inválido", { status: 400 }); }

  const messages = parseWebhook(body);
  if (messages.length) {
    after(async () => {
      for (const [idx, m] of messages.entries()) {
        if (!m.id || !m.from) continue;
        const user = await userByPhone(m.from);
        if (user && user.enabled) await markRead(m.id);
        const send = (t: string) => sendText(m.from, t);
        const sendDoc = (bytes: Uint8Array, name: string, caption?: string, mime?: string) => sendDocument(m.from, bytes, name, caption, mime);
        const known = !!(user && user.enabled);
        let attachment: Attachment | null = null;
        let pdfs: { data: string }[] | undefined;
        let text = m.text?.trim() || "";
        let images: { data: string; mediaType: ImageType }[] | undefined;
        let fixedReply: string | undefined;
        if (m.type === "image") {
          // Photos: Sofía reads them (invoices, delivery notes, labels, handwritten counts). Only for known, enabled people.
          text = `[foto]${text ? " " + text : ""}`;
          if (known && m.media) attachment = { mediaId: m.media.id, mime: m.media.mime, name: null, kind: "image" };
          if (user && user.enabled && m.media) {
            const img = await downloadImage(m.media.id).catch((e: Error) => ({ ok: false as const, why: e.message }));
            if (img.ok) images = [{ data: img.data, mediaType: img.mediaType }];
            else {
              console.error("[sofia] foto:", img.why);
              fixedReply = "No pude abrir esa foto 😕 ¿Me la mandas otra vez, o me escribes lo que dice?";
            }
          }
        } else if (m.type === "document") {
          // PDFs: Sofía reads them (if not too heavy) and can save them, e.g. to a container's documents.
          // Word and Excel: she can't read them, but she saves them and sends them back when asked.
          const name = m.media?.filename ?? null;
          text = `[documento${name ? `: ${name}` : ""}]${text ? " " + text : ""}`;
          const isPdf = m.media?.mime === "application/pdf" || /\.pdf$/i.test(name ?? "");
          const office = !isPdf && (isOffice(m.media?.mime ?? "") || OFFICE_NAME.test(name ?? ""));
          if (!isPdf && !office) fixedReply = "Ese tipo de archivo no lo guardo 😕 Mándamelo en PDF, foto, Word o Excel.";
          else if (known && m.media && office) {
            attachment = { mediaId: m.media.id, mime: m.media.mime, name, kind: "document" };
            text += " (archivo de Word o Excel: no veo su contenido, pero lo puedo guardar)";
          } else if (known && m.media) {
            attachment = { mediaId: m.media.id, mime: "application/pdf", name, kind: "document" };
            const got = await downloadMedia(m.media.id, 3_000_000).catch((e: Error) => ({ ok: false as const, why: e.message }));
            if (got.ok && got.data.subarray(0, 5).toString("latin1") === "%PDF-") pdfs = [{ data: got.data.toString("base64") }];
            else text += " (no pude leer su contenido: es muy pesado; igual se puede guardar)";
          }
        } else if (!text) {
          // Voice notes, stickers, documents…: not read yet, so say so instead of guessing.
          text = m.type === "audio" ? "[nota de voz]" : `[${m.type || "mensaje"}]`;
          fixedReply = m.type === "audio"
            ? "Todavía no escucho notas de voz 🎙️ ¿Me lo escribes? Las fotos sí las leo 📷"
            : "Por ahora leo mensajes de texto, fotos y PDF ✍️📷📄 (y guardo Word y Excel) ¿Me lo escribes?";
        }
        // A file with no words: maybe the first of several forwarded together; Sofía answers once for all of them.
        const burst = !!attachment && !m.text?.trim() && !fixedReply;
        const moreComing = burst && messages.slice(idx + 1).some((x) => x.from === m.from);
        await handleIncoming({ conv: m.from, channel: "whatsapp", user, text, images, waId: m.id, send, sendDoc, pdfs, attachment, profileName: m.name, fixedReply, burst, moreComing });
      }
    });
  }
  return NextResponse.json({ ok: true });
}
