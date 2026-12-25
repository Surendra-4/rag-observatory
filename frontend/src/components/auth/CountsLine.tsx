import Link from "next/link";

/** Said wherever an account can be made. */
export function CountsLine() {
  return (
    <p className="text-sm text-fg-muted">
      The site counts how it is used, to improve it. You can turn that off in Account. <Link href="/privacy#usage" className="link whitespace-nowrap">What is counted</Link>
    </p>
  );
}
