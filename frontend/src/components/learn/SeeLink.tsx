"use client";

import Link from "next/link";
import { ArrowRightIcon } from "@/components/ui/icons";
import type { Way } from "./Part";
import { useVisitor } from "./useVisitor";

/** Where to see what was just read about: on the reader's own files, questions and indexes, or what a `visitor` has in their place. */
export function SeeLink({ own, visitor }: { own: Way; visitor: Way }) {
  const { href, text } = useVisitor() ? visitor : own;
  return (
    <Link href={href} className="link mt-1.5 inline-flex min-h-9 items-center gap-1.5 max-sm:min-h-11">
      {text}<ArrowRightIcon />
    </Link>
  );
}
