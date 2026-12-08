// A document shared with a customer by WhatsApp. No sign-in: the signed link is the key (valid 90 days),
// and it only opens the one document it was made for.
import { readDocToken } from "@/lib/auth";
import { orderPdf, quotePdf, statementPdf } from "@/lib/documents";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await readDocToken(token.replace(/\.pdf$/, ""));
  if (!d) return new Response("Este enlace no es válido o ya venció. Pide uno nuevo a Cano Hogar.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const doc = d.t === "est" ? await statementPdf(d.id) : d.t === "cot" ? await quotePdf(d.id) : await orderPdf(d.id, d.t, d.p === 1);
  if (!doc) return new Response("Documento no encontrado.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const download = new URL(req.url).searchParams.get("descargar") === "1";
  return new Response(Buffer.from(doc.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
