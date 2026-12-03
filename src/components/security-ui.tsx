import { EVENT_LABEL } from "@/lib/security";

export function EventPill({ event }: { event: string }) {
  const tone = event === "ok" ? "in" : ["bad_password", "bad_code", "blocked", "inactive"].includes(event) ? "out" : "adj";
  return <span className={"pill " + tone}>{EVENT_LABEL[event] ?? event}</span>;
}
