import { NextResponse } from "next/server";
import { alerts } from "@/lib/alerts";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Daily alerts email, called by Vercel Cron (see vercel.json) with "Authorization: Bearer CRON_SECRET".
 * Sends through Resend when RESEND_API_KEY and DIGEST_TO are set; otherwise only returns the digest.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("No autorizado", { status: 401 });
  const list = await alerts(true);
  const base = process.env.APP_URL ?? `https://${req.headers.get("host")}`;
  const color = { bad: "#b42318", warn: "#9a6a00", info: "#6b5d50" };
  const html = `<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#1d1612">
    <h2 style="font-family:Georgia,serif;color:#8f6519">Cano Hogar · Alertas del día</h2>
    ${list.length === 0 ? "<p>Todo en orden: no hay alertas hoy.</p>" : `<p>${list.length} ${list.length === 1 ? "cosa necesita" : "cosas necesitan"} atención:</p>
    <table style="width:100%;border-collapse:collapse">${list.map((a) => `<tr><td style="padding:8px 0;border-top:1px solid #eee">
      <span style="color:${color[a.level]};font-weight:bold">${esc(a.area)}</span><br><a href="${esc(base + a.href)}" style="color:#1d1612;font-weight:bold">${esc(a.title)}</a><br>
      <span style="color:#6b5d50;font-size:13px">${esc(a.detail)}</span></td></tr>`).join("")}</table>`}
    <p style="margin-top:20px"><a href="${esc(base)}/alerts" style="background:#b7862c;color:#1c140e;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:bold">Abrir el sistema</a></p></div>`;
  const key = process.env.RESEND_API_KEY, to = process.env.DIGEST_TO;
  if (!key || !to) return NextResponse.json({ sent: false, reason: "Falta RESEND_API_KEY o DIGEST_TO", alerts: list.length });
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.DIGEST_FROM ?? "Cano Hogar <onboarding@resend.dev>", to: to.split(",").map((s) => s.trim()), subject: `Cano Hogar · ${list.length} alertas hoy`, html }),
  });
  return NextResponse.json({ sent: r.ok, status: r.status, alerts: list.length }, { status: r.ok ? 200 : 502 });
}
