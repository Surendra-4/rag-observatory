"use client";

import * as React from "react";
import { getToken } from "@/lib/auth/token";
import { toFinding, type FindingSlug } from "@/lib/learn/findings";
import { count, type CountedPage } from "@/lib/usage";

const PAGES: Readonly<Record<string, CountedPage>> = {
  "/": "home", "/learn": "learn", "/findings": "findings", "/privacy": "privacy",
  "/ask": "ask", "/files": "files", "/indexes": "indexes", "/settings": "settings", "/account": "account", "/dashboard": "dashboard",
};

/** Whether there is a post at an address under /findings. Someone who is told that there is none has read none. */
const isPost = (slug: string): boolean => typeof toFinding(slug as FindingSlug).label === "string";

/** Which page `pathname` is, without saying which file or which post. Null for one that is not counted, such as the sign-in page. */
export function countedPage(pathname: string): CountedPage | null {
  if (Object.hasOwn(PAGES, pathname)) return PAGES[pathname];
  if (/^\/files\/[^/]+$/.test(pathname)) return "file";
  const [, slug] = /^\/findings\/([^/]+)$/.exec(pathname) ?? [];
  return slug && isPost(slug) ? "post" : null;
}

/**
 * Counts each page someone comes to, once it is `known` who they are. Signing in or out on a page is not coming to it again.
 * Of someone who is not signed in, a page counts once for as long as the site stays open in the tab: that is one visit, and a call less.
 */
export function useCountedPages(pathname: string, known: boolean): void {
  const counted = React.useRef<string | null>(null);
  const visited = React.useRef(new Set<CountedPage>());
  React.useEffect(() => {
    if (!known || counted.current === pathname) return;
    counted.current = pathname;
    const page = countedPage(pathname);
    if (!page) return;
    if (getToken() === null) {
      if (visited.current.has(page)) return;
      visited.current.add(page);
    }
    count("page_read", { kind: page });
  }, [pathname, known]);
}
