import { pageMeta } from "@/lib/seo/meta";

/** The page runs in the browser, so its head is given here. */
export const metadata = pageMeta({ kind: "room", path: "/auth/callback", title: "Signing in" });

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
