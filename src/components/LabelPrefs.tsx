"use client";
// Remembers the last label format on this device, so the next print starts with the same sticker size.
import { useEffect } from "react";

export function LabelPrefs({ value }: { value: string }) {
  useEffect(() => {
    document.cookie = `cano_label=${encodeURIComponent(value)}; path=/labels; max-age=31536000; samesite=lax`;
  }, [value]);
  return null;
}
