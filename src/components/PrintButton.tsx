"use client";
export function PrintButton({ label = "Imprimir" }: { label?: string }) {
  return <button type="button" onClick={() => window.print()}>{label}</button>;
}
