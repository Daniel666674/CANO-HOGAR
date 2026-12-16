import { NextResponse, type NextRequest } from "next/server";
import { CHANGE_PASSWORD_PATH, COOKIE, canAccess, readSession } from "@/lib/auth";

// Files the browser must fetch without a session: brand, PWA manifest, icons, service worker, offline page.
// /api/cron checks its own secret (CRON_SECRET). /api/whatsapp checks Meta's signature (WHATSAPP_APP_SECRET). /api/nexus checks its bearer token (NEXUS_METRICS_TOKEN). /api/camaras-agente checks the office computer's token (CAMARAS_TOKEN). /d/<token> serves a document shared with a customer: the signed token is the key.
const PUBLIC = ["/brand", "/icons", "/manifest.webmanifest", "/sw.js", "/offline.html", "/icon.png", "/api/cron", "/d", "/api/whatsapp", "/tienda", "/api/nexus", "/api/camaras-agente"];

// First gate (fast, no database): is there a valid signed session? Pages and actions then re-check the user
// against the database (active, same role, same session version) through requireUser / requireAdmin.
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (path === "/tienda" || path.startsWith("/tienda/") || path === "/privacidad") {
    // The customer's online store (the signed link is the key) and the public privacy policy that Meta links to.
    // The layout draws both without the app's menu.
    const headers = new Headers(req.headers);
    headers.set("x-store", "1");
    return NextResponse.next({ request: { headers } });
  }
  if (PUBLIC.some((p) => path === p || path.startsWith(p + "/"))) return NextResponse.next();
  if (path === "/login") {
    // Lets the layout show the login form (not the "session ended" screen) to someone with a revoked cookie.
    const headers = new Headers(req.headers);
    headers.set("x-login-page", "1");
    return NextResponse.next({ request: { headers } });
  }
  const s = await readSession(req.cookies.get(COOKIE)?.value);
  if (!s) {
    if (path.startsWith("/api/")) return new NextResponse("Sesión terminada", { status: 401 });
    return NextResponse.redirect(new URL("/login", req.url));
  }
  // A password set by an administrator must be replaced before anything else.
  if (s.mc && path !== CHANGE_PASSWORD_PATH) {
    if (path.startsWith("/api/")) return new NextResponse("Cambia tu contraseña", { status: 403 });
    return NextResponse.redirect(new URL(CHANGE_PASSWORD_PATH, req.url));
  }
  if (!canAccess(s.role, path)) {
    if (path.startsWith("/api/")) return new NextResponse("Sin permiso", { status: 403 });
    const url = new URL("/", req.url);
    url.searchParams.set("error", s.role === "vendedor" ? "Esa sección no está disponible para vendedores." : "Esa sección es solo para administradores.");
    return NextResponse.redirect(url);
  }
  // Never trust this header from the browser: only the proxy sets it, for /login.
  const headers = new Headers(req.headers);
  headers.delete("x-login-page");
  headers.delete("x-store");
  headers.set("x-path", path); // lets the layout know which page is open
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
