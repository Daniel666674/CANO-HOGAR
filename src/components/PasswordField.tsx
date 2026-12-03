"use client";
// Temporary password box with a "Generar" button: a random, easy-to-dictate password (word-word-number-word).
import { useState } from "react";

const WORDS = ["tela", "rollo", "cobija", "lino", "seda", "manta", "funda", "cojin", "toalla", "sabana", "hilo", "telar",
  "azul", "verde", "rojo", "gris", "crema", "beige", "ocre", "cafe", "dorado", "marfil", "coral", "perla",
  "puerto", "bodega", "camion", "barco", "patio", "estante", "caja", "piso", "norte", "valle", "monte", "rio"];

function generate() {
  const r = new Uint32Array(4);
  crypto.getRandomValues(r);
  const w = (i: number) => WORDS[r[i] % WORDS.length];
  return `${w(0)}-${w(1)}-${String(r[2] % 900 + 100)}-${w(3)}`;
}

export function PasswordField({ name, label }: { name: string; label: string }) {
  const [v, setV] = useState("");
  return (
    <label>{label}
      <span style={{ display: "flex", gap: 6 }}>
        <input name={name} type="text" value={v} onChange={(e) => setV(e.target.value)} minLength={10} maxLength={128} required autoComplete="off" spellCheck={false} style={{ flex: 1, minWidth: 0 }} />
        <button type="button" className="ghost sm" onClick={() => setV(generate())}>Generar</button>
      </span>
    </label>
  );
}
