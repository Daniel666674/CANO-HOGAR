import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, isAdminPath, readSession } from "@/lib/auth";

// Files the browser must fetch without a session: brand, PWA manifest, icons, service worker, offline page.
// /api/cron checks its own secret (CRON_SECRET).
const PUBLIC = ["/brand", "/icons", "/manifest.webmanifest", "/sw.js", "/offline.html", "/icon.png", "/api/cron"];

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (path === "/login" || PUBLIC.some((p) => path === p || path.startsWith(p + "/"))) return NextResponse.next();
  const s = await readSession(req.cookies.get(COOKIE)?.value);
  if (!s) return NextResponse.redirect(new URL("/login", req.url));
  if (s.role !== "admin" && isAdminPath(path)) {
    if (path.startsWith("/api/")) return new NextResponse("Solo administradores", { status: 403 });
    const url = new URL("/", req.url);
    url.searchParams.set("error", "Esa sección es solo para administradores.");
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
