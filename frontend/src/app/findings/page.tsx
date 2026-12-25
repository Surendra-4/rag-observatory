import type { Metadata } from "next";
import { PostList } from "@/components/findings/PostList";
import { FindingsPlate } from "@/components/plates/FindingsPlate";
import { PageHeader } from "@/components/ui/Page";
import { POSTS } from "@/content/findings";

const ABOUT = "Questions about retrieval that I answered with an experiment, each with its numbers and the script that made them.";

export const metadata: Metadata = { title: "Findings", description: ABOUT };

export default function Page() {
  return (
    <>
      <PageHeader title="Findings" description={ABOUT} plate={<FindingsPlate className="h-[13.75rem] w-auto" />} />
      <PostList posts={POSTS} />
    </>
  );
}
