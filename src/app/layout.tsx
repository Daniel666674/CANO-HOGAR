import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { Pwa } from "@/components/Pwa";
import { Scanner } from "@/components/Scanner";
import { MobileMenu } from "@/components/MobileMenu";
import { logout } from "./actions";
import { currentUser, seesPrices } from "@/lib/session";
import { COOKIE, ROLE_LABEL, readSession } from "@/lib/auth";
import { cookies, headers } from "next/headers";
import { PasskeyOffer } from "@/components/Passkey";
import { getAllSettings } from "@/lib/settings";
import { passkeyCount } from "@/lib/passkeys";
import { THEME_COOKIE, themeOf } from "@/lib/theme";

export const metadata: Metadata = {
  title: "Cano Hogar · Inventario",
  applicationName: "Cano Hogar",
  icons: { apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Cano Hogar", statusBarStyle: "black" },
};
export const viewport: Viewport = { themeColor: "#1c140e", width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The customers' online store has its own look, with no app menu and no session.
  if ((await headers()).get("x-store") === "1") {
    return (
      <html lang="es">
        <head>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
          <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600;700&family=Inter:wght@400;500;600;700&display=swap" />
          <meta name="robots" content="noindex" />
        </head>
        <body className="store-body">{children}</body>
      </html>
    );
  }
  const user = await currentUser();
  // A valid cookie for a user who was deactivated or deleted: block the page.
  const stale = !user && !!(await readSession((await cookies()).get(COOKIE)?.value));
  const h = await headers(), jar = await cookies();
  const onLogin = h.get("x-login-page") === "1";
  const path = h.get("x-path") ?? "";
  const theme = themeOf(jar.get(THEME_COOKIE)?.value);
  const settings = user ? await getAllSettings() : null;
  const session = user ? await readSession(jar.get(COOKIE)?.value) : null;
  // Just signed in with the password on this device: offer fingerprint / Face ID once.
  const fresh = !!session?.at && Date.now() - session.at < 10 * 60e3;
  // Administrators must have fingerprint/Face ID or the 6-digit code when Configuración asks for it.
  const mustSecure = !!user && user.role === "admin" && !!settings?.require_2fa_admin && !user.totpEnabled
    && !path.startsWith("/account") && (await passkeyCount(user.id)) === 0;
  return (
    <html lang="es" data-theme={theme === "auto" ? undefined : theme}>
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
            <main className="content">
              {settings?.passkeys_enabled && fresh && !mustSecure && <PasskeyOffer userId={user.id} />}
              {mustSecure ? (
                <div className="card" style={{ maxWidth: 560 }}>
                  <h1 style={{ marginBottom: 8 }}>Protege tu cuenta para continuar</h1>
                  <p>La configuración de la empresa exige que los administradores entren con <b>huella o Face ID</b> o con <b>código de verificación</b>, porque ven costos, cartera y usuarios.</p>
                  <p className="muted small">Toma un minuto y lo haces una sola vez por dispositivo.</p>
                  <a className="btn" href="/account#huella">Ir a Mi cuenta y activarlo</a>
                </div>
              ) : children}
            </main>
            <Scanner finance={seesPrices(user)} />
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
