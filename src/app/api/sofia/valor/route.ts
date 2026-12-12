import { isAdmin } from "@/lib/session";
import { valueReportPdf } from "@/lib/documents";
import { thisMonth } from "@/lib/sofia/value";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** "Lo que Sofía hizo" as a PDF, for administrators only. ?mes=YYYY-MM (default: this month). */
export async function GET(req: Request) {
  if (!(await isAdmin())) return new Response("No autorizado", { status: 401 });
  const mes = new URL(req.url).searchParams.get("mes") ?? "";
  const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(mes) && mes <= thisMonth() ? mes : thisMonth();
  const { bytes, name } = await valueReportPdf(ym);
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\w .-]/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
