import { after, NextResponse } from "next/server";
import { handleIncoming } from "@/lib/sofia/agent";
import { markRead, parseWebhook, sendText, userByPhone, verifySignature } from "@/lib/sofia/whatsapp";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
      for (const m of messages) {
        if (!m.id || !m.from) continue;
        const user = await userByPhone(m.from);
        if (user && user.enabled) await markRead(m.id);
        const text = m.text?.trim()
          || (m.type === "audio" ? "[nota de voz]" : m.type === "image" ? "[foto]" : `[${m.type || "mensaje"}]`);
        const unsupported = !m.text?.trim();
        const send = (t: string) => sendText(m.from, t);
        // v1 reads text only: say so instead of guessing what an audio or photo says.
        await handleIncoming({
          conv: m.from, channel: "whatsapp", user, text, waId: m.id, send, profileName: m.name,
          fixedReply: unsupported ? "Por ahora solo leo mensajes de texto ✍️ ¿Me lo escribes?" : undefined,
        });
      }
    });
  }
  return NextResponse.json({ ok: true });
}
