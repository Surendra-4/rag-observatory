import Link from "next/link";
import { Contents } from "@/components/learn/Contents";
import type { PagePart } from "@/components/learn/PartLinks";
import { ArrowRightIcon } from "@/components/ui/icons";

/** The way back to the list, and what is on the page. */
export function PostContents({ parts }: { parts: readonly PagePart[] }) {
  return (
    <Contents parts={parts}>
      <Link href="/findings" className="inline-flex min-h-11 items-center gap-2 rounded font-semibold decoration-accent underline-offset-4 hover:underline"><ArrowRightIcon className="rotate-180 text-accent" />All findings</Link>
    </Contents>
  );
}
