import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, isAdminPath, readSession } from "@/lib/auth";

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (path === "/login" || path.startsWith("/brand/")) return NextResponse.next();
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
