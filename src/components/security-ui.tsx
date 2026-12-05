import { EVENT_LABEL } from "@/lib/security";

export function EventPill({ event }: { event: string }) {
  const tone = event === "ok" || event === "ok_passkey" ? "in" : ["bad_password", "bad_code", "bad_passkey", "blocked", "inactive"].includes(event) ? "out" : "adj";
  return <span className={"pill " + tone}>{EVENT_LABEL[event] ?? event}</span>;
}
