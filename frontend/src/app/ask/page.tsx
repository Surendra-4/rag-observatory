import { AskPage } from "@/components/ask/AskPage";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/ask", title: "Ask" });

export default function Page() {
  return <AskPage />;
}
