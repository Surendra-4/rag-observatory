import { FilePage } from "@/components/files/FilePage";
import { pageMeta } from "@/lib/seo/meta";

/** The page names the tab after the file (see TabTitle). The server does not know who is asking, so not what the file is called. */
export const metadata = pageMeta({ kind: "room", path: "./", title: { absolute: "" } });

/**
 * A server makes the page of a file when someone opens it. A static export has
 * no server and does not build without at least one page made ahead of time.
 */
export const generateStaticParams = process.env.OUTPUT === "export" ? () => [{ id: "_" }] : undefined;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <FilePage id={(await params).id} />;
}
