import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { ArrowRightIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";

/** Said where a task is done: the one next thing that makes sense, and never a second beside it. */
export function NextRoom({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <p className={cn("flex", className)}>
      <Link href={href} className={buttonClass({ variant: "secondary", size: "sm" }, "max-w-full !shrink !whitespace-normal py-2 text-start")}>
        <span className="min-w-0 break-words">Next: {children}</span><ArrowRightIcon className="shrink-0" />
      </Link>
    </p>
  );
}
