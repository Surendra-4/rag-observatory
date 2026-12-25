import { qrCode } from "@/lib/qr";
import type { Upi } from "@/lib/support";

/** What a UPI app reads from the code: whom to pay, the name, and that it is in rupees. How much is for the person to say. */
export const payAddress = ({ id, name }: Upi): string => `upi://pay?pa=${id}&pn=${encodeURIComponent(name)}&cu=INR`;

/** The light margin that a reader needs around a code, in squares. */
const MARGIN = 4;

/** Drawn with the page, when the site is built: nobody else is asked for it. Dark on white in both themes, as not every app reads the reverse. */
export function UpiCode({ upi }: { upi: Upi }) {
  const rows = qrCode(payAddress(upi));
  const side = rows.length + 2 * MARGIN;
  const dark = rows.flatMap((row, y) => Array.from(row.matchAll(/1+/g), ({ 0: run, index }) => `M${index + MARGIN} ${y + MARGIN}h${run.length}v1h-${run.length}z`)).join("");
  return (
    <svg viewBox={`0 0 ${side} ${side}`} role="img" aria-label="QR code of the UPI ID below" shapeRendering="crispEdges" className="block w-60 max-w-full rounded border border-border">
      <path d={`M0 0h${side}v${side}h-${side}z`} fill="#fff" />
      <path d={dark} fill="#000" />
    </svg>
  );
}
