import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = { title: "Inventario Cano Hogar" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
      <body>
        <nav>
          <span className="brand">Cano Hogar</span>
          <Link href="/">Resumen</Link>
          <Link href="/products">Productos</Link>
          <Link href="/movements">Movimientos</Link>
        </nav>
        <main>{children}</main>
      </body>
    </html>
  );
}
