import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { Pwa } from "@/components/Pwa";
import { Scanner } from "@/components/Scanner";
import { MobileMenu } from "@/components/MobileMenu";
import { logout } from "./actions";
import { currentUser, seesFinance } from "@/lib/session";
import { COOKIE, ROLE_LABEL, readSession } from "@/lib/auth";
import { cookies, headers } from "next/headers";

export const metadata: Metadata = {
  title: "Cano Hogar · Inventario",
  applicationName: "Cano Hogar",
  icons: { apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Cano Hogar", statusBarStyle: "black" },
};
export const viewport: Viewport = { themeColor: "#1c140e", width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  // A valid cookie for a user who was deactivated or deleted: block the page.
  const stale = !user && !!(await readSession((await cookies()).get(COOKIE)?.value));
  const onLogin = (await headers()).get("x-login-page") === "1";
  return (
    <html lang="es">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600;700&family=Inter:wght@400;500;600;700&display=swap" />
      </head>
      <body>
        {user && !user.mustChangePassword ? (
          <div className="shell">
            <MobileMenu />
            <aside className="side">
              <div className="brand">
                <img src="/brand/mono.jpg" alt="" />
                <span><b>Cano Hogar</b><small>Lencería de hogar</small></span>
              </div>
              <Nav role={user.role} />
              <div className="grow" />
              <Pwa />
              <div className="who">
                <a href="/account" title="Mi cuenta"><b>{user.name}</b><small>{ROLE_LABEL[user.role]}</small></a>
                <form action={logout}><button className="link">Salir</button></form>
              </div>
            </aside>
            <main className="content">{children}</main>
            <Scanner finance={seesFinance(user)} />
          </div>
        ) : stale && onLogin ? (
          <main><div className="flash error" style={{ margin: 16, textAlign: "center" }}>Por seguridad tu sesión anterior se cerró. Vuelve a ingresar.</div>{children}</main>
        ) : stale ? (
          <main className="login"><div className="card" style={{ maxWidth: 380 }}>
            <h1>Sesión terminada</h1>
            <p className="muted">Por seguridad tu sesión se cerró: cambió tu contraseña o tus permisos, se cerraron las sesiones en todos los dispositivos o tu acceso fue desactivado.</p>
            <form action={logout}><button>Volver a ingresar</button></form>
          </div></main>
        ) : <main>{children}</main>}
      </body>
    </html>
  );
}
