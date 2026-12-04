// Barcode format checks with no database access (usable from any module).

/** Check digit of any GTIN (EAN-8, UPC-A, EAN-13): the digits before the last one. */
export function gtinCheck(body: string) {
  let s = 0;
  for (let i = 0; i < body.length; i++) s += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (s % 10)) % 10;
}

/**
 * Why a typed barcode can't be right, or null. Catches the most common mistake (one wrong digit when typing an
 * EAN/UPC code by hand): those codes carry a check digit. Other codes (Code 128 such as "1435249020") are accepted.
 */
export function codeProblem(code: string): string | null {
  if (!code) return "Escribe el código.";
  if (code.length > 48) return "El código es demasiado largo (máximo 48 caracteres).";
  if (!/^[\x21-\x7e]+$/.test(code)) return "El código solo puede tener letras sin tilde, números y símbolos simples (sin espacios ni ñ).";
  if (/^\d{8}$|^\d{12}$|^\d{13}$/.test(code) && gtinCheck(code.slice(0, -1)) !== Number(code.at(-1))) {
    const ok = code.slice(0, -1) + gtinCheck(code.slice(0, -1));
    return `El código ${code} tiene un dígito mal: el último número debería ser ${ok.at(-1)} (${ok}). Revísalo contra la etiqueta.`;
  }
  return null;
}
