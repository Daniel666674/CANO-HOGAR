import bwipjs from "bwip-js/node";

/** SVG for a label: EAN-13 when the code is a valid 13-digit EAN, otherwise Code 128. */
export function barcodeSvg(text: string): string {
  const base = { height: 12, includetext: false, paddingwidth: 2, paddingheight: 1 };
  if (/^\d{13}$/.test(text)) {
    try { return bwipjs.toSVG({ bcid: "ean13", text, ...base }); } catch { /* bad check digit: use Code 128 */ }
  }
  return bwipjs.toSVG({ bcid: "code128", text, ...base });
}
