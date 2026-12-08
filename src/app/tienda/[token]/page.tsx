import type { Metadata } from "next";
import { openStore, storeAccount, storeCatalog } from "@/lib/portal";
import { customerPricer } from "@/lib/price-lists";
import { Store } from "./store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cano Hogar · Tienda", robots: { index: false, follow: false } };

export default async function StorePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const gate = await openStore(token, true);
  if (!gate.ok) {
    return (
      <main className="store-closed">
        <img src="/brand/mono.jpg" alt="" width={72} height={72} />
        <h1>Cano Hogar</h1>
        <p>{gate.why}</p>
      </main>
    );
  }
  const c = gate.customer, s = gate.settings;
  const [catalog, account, pricer] = await Promise.all([storeCatalog(c.id, s), storeAccount(c.id), customerPricer(c.id, [])]);
  return (
    <Store
      token={token}
      customer={{ name: c.name, contact: c.contact, city: c.city, creditDays: c.creditDays }}
      listName={pricer.rule?.name ?? null}
      welcome={s.store_welcome}
      minOrderCents={s.store_min_order * 100}
      showQty={s.store_show_qty}
      catalog={catalog}
      account={account}
    />
  );
}
