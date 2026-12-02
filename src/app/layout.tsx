import type { Metadata } from "next";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { logout } from "./actions";
import { cookies } from "next/headers";
import { COOKIE, isValidSession } from "@/lib/auth";

export const metadata: Metadata = { title: "Inventario Cano Hogar" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const authed = await isValidSession((await cookies()).get(COOKIE)?.value);
  return (
    <html lang="es">
      <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
      <body>
        {authed ? (
          <div className="shell">
            <aside className="side">
              <div className="brand"><i>CH</i><span>Cano Hogar</span></div>
              <Nav />
              <div className="grow" />
              <form action={logout}><button className="link">Cerrar sesión</button></form>
            </aside>
            <main className="content">{children}</main>
          </div>
        ) : <main>{children}</main>}
      </body>
    </html>
  );
}
