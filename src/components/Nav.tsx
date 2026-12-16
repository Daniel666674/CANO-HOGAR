"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { canAccess } from "@/lib/auth";
import type { Role } from "@/db/schema";

const I = {
  home: "M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z",
  box: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  swap: "M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7",
  check: "M4 12l5 5L20 6M4 20h16",
  truck: "M2 6h11v10H2zM13 9h5l3 3v4h-8M6 19a2 2 0 1 0 0-.01M17 19a2 2 0 1 0 0-.01",
  pin: "M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11zM12 12a2.5 2.5 0 1 0 0-.01",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  scan: "M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M4 12h16",
  tag: "M3 12V3h9l9 9-9 9zM7.5 7.5h.01",
  layers: "M12 3 3 8l9 5 9-5zM3 13l9 5 9-5",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  barcode: "M4 5v14M7 5v14M11 5v14M14 5v14M18 5v14M20 5v14",
  cart: "M3 4h2l2.5 11h10L20 7H6M9 20h.01M17 20h.01",
  inbox: "M12 3v12M7 10l5 5 5-5M4 20h16",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  alert: "M12 3 2 20h20zM12 10v5M12 18h.01",
  sliders: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
  percent: "M19 5 5 19M7 7h.01M17 17h.01",
  db: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  doc: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  wallet: "M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-4 2 4M16 13.5h.01",
  coins: "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7M18 14a6 6 0 0 1 4 7",
  chat: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12zM8.5 12h.01M12 12h.01M15.5 12h.01",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  invoice: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3",
  ship: "M2 15h20l-2 5H4zM5 15V9h6v6M11 15V6h7v9M7 12h2M13 9h3M13 12h3",
  bank: "M3 10 12 4l9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 21h18",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  quote: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  medal: "M8 3h8l-2 6h-4zM12 21a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM12 13v4",
  cube: "M12 2l9 5v10l-9 5-9-5V7l9-5zM3 7l9 5 9-5M12 12v10",
  camera: "M23 7l-7 5 7 5V7zM3 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
  help: "M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
};
type NavItem = [string, string, keyof typeof I];
const GROUPS: { title?: string; links: NavItem[] }[] = [
  { links: [["/", "Resumen", "home"], ["/alerts", "Alertas", "bell"], ["/scan", "Escáner", "scan"]] },
  { title: "Ventas", links: [["/orders", "Pedidos", "doc"], ["/quotes", "Cotizaciones", "quote"], ["/customers", "Clientes", "people"], ["/crm", "Seguimiento", "target"], ["/commissions", "Comisiones", "medal"], ["/receivables", "Cartera", "wallet"], ["/payments", "Pagos", "coins"], ["/reconcile", "Conciliación", "bank"], ["/price-lists", "Listas de precios", "percent"]] },
  { title: "Inventario", links: [["/products", "Productos", "box"], ["/categories", "Categorías", "layers"], ["/stock", "Existencias por bodega", "grid"], ["/labels", "Etiquetas", "barcode"]] },
  { title: "Operaciones", links: [["/bodega-virtual", "Bodega virtual", "cube"], ["/picking", "Alistamiento", "list"], ["/movements", "Movimientos", "swap"], ["/purchases", "Compras", "inbox"], ["/returns", "Devoluciones", "undo"], ["/transfers", "Traslados", "pin"], ["/adjustments", "Ajustes y mermas", "sliders"], ["/count", "Conteo físico", "check"], ["/close", "Cierre del día", "lock"]] },
  { title: "Abastecimiento", links: [["/imports", "Importaciones", "ship"], ["/payables", "Cuentas por pagar", "invoice"], ["/reorder", "Por reponer", "alert"], ["/purchase-orders", "Órdenes de compra", "cart"], ["/suppliers", "Proveedores", "truck"]] },
  { title: "Análisis", links: [["/reports", "Reportes", "chart"], ["/abc", "Análisis ABC", "trend"], ["/pricing", "Precios y márgenes", "percent"]] },
  { title: "Administración", links: [["/sofia", "Sofía (WhatsApp)", "chat"], ["/camaras", "Cámaras", "camera"], ["/locations", "Bodegas", "pin"], ["/users", "Usuarios", "user"], ["/settings", "Configuración", "gear"], ["/data", "Respaldo y datos", "db"], ["/scanner", "Probar lector", "barcode"], ["/help", "Ayuda", "help"]] },
];

export function Nav({ role }: { role: Role }) {
  const path = usePathname();
  return (
    <>
      {GROUPS.map((g) => ({ ...g, links: g.links.filter(([href]) => canAccess(role, href)) })).filter((g) => g.links.length).map((g, gi) => (
        <div className="nav-group" key={gi}>
          {g.title && <div className="nav-title">{g.title}</div>}
          {g.links.map(([href, label, icon]) => {
            const on = href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
            return (
              <Link key={href} href={href} className={"nav" + (on ? " active" : "")}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={I[icon]} /></svg>
                {label}
              </Link>
            );
          })}
        </div>
      ))}
    </>
  );
}
