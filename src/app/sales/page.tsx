import { redirect } from "next/navigation";

// Direct sales were replaced by orders: every sale needs a customer, a remisión and a receivable.
export default function Page() {
  redirect("/orders");
}
