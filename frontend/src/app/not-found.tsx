import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="mx-auto max-w-[40rem] p-6 py-16 sm:p-10">
      <h1 className="text-3xl font-extrabold tracking-[-0.02em]">There is no page here</h1>
      <p className="mt-3 max-w-[40rem] text-lg text-fg-muted">The address may be old or mistyped.</p>
      <Link href="/" className={buttonClass({}, "mt-6")}>Go home</Link>
    </div>
  );
}
