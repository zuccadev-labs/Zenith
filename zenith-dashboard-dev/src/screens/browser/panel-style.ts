import type { CSSProperties } from "react";

/** What Cloud Code may set on an item. Nothing that leaves its box, covers the page or loads an address. */
const ALLOWED = new Set<string>([
  "color",
  "background",
  "backgroundColor",
  "opacity",
  "border",
  "borderColor",
  "borderStyle",
  "borderWidth",
  "borderRadius",
  "borderTop",
  "borderBottom",
  "borderLeft",
  "borderRight",
  "padding",
  "paddingTop",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "font",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "textAlign",
  "textDecoration",
  "textTransform",
  "whiteSpace",
  "display",
  "gap",
  "justifyContent",
  "alignItems",
  "width",
  "maxWidth",
  "height",
  "maxHeight",
  "objectFit",
]);

export function panelStyle(style: unknown): CSSProperties | undefined {
  if (!style || typeof style !== "object") return undefined;
  const entries = Object.entries(style).filter(([name, v]) =>
    ALLOWED.has(name) && (typeof v === "number" || (typeof v === "string" && v.length < 200 && !/url\(|image|src\(|\\/i.test(v)))
  );
  return entries.length ? Object.fromEntries(entries) : undefined;
}
