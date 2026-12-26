"use client";

import * as React from "react";
import { getToken } from "@/lib/auth/token";
import { CHAPTER_SLUGS, GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import { toFinding, type FindingSlug } from "@/lib/learn/findings";
import { useHasPipelines } from "@/lib/serverSays";
import { count, PAGES_WITH_PIPELINES, type CountedPage } from "@/lib/usage";

const PAGES: Readonly<Record<string, CountedPage>> = {
  "/": "home", "/learn": "learn", "/findings": "findings", "/privacy": "privacy",
  "/ask": "ask", "/files": "files", "/indexes": "indexes", "/settings": "settings", "/account": "account", "/dashboard": "dashboard",
  "/build": "build", "/evaluate": "evaluate", "/p": "shared", // only on a server with pipelines
};

/** Whether there is a post at an address under /findings. Someone who is told that there is none has read none. */
const isPost = (slug: string): boolean => typeof toFinding(slug as FindingSlug).label === "string";

/** A chapter counts as "How it works", and so does the glossary: that is all that the Privacy page says of them. */
const COURSE: readonly string[] = [...CHAPTER_SLUGS.map(chapterPath), GLOSSARY_PATH];

/** Which page `pathname` is, without saying which file, which post or which chapter of "How it works". Null for one that is not counted, such as the sign-in page. */
export function countedPage(pathname: string): CountedPage | null {
  if (Object.hasOwn(PAGES, pathname)) return PAGES[pathname];
  if (/^\/files\/[^/]+$/.test(pathname)) return "file";
  if (COURSE.includes(pathname)) return "learn";
  const [, slug] = /^\/findings\/([^/]+)$/.exec(pathname) ?? [];
  return slug && isPost(slug) ? "post" : null;
}

const needsPipelines = (page: CountedPage | null): boolean => (PAGES_WITH_PIPELINES as readonly (string | null)[]).includes(page);

/**
 * Counts each page someone comes to, once it is `known` who they are. Signing in or out on a page is not coming to it again.
 * Of someone who is not signed in, a page counts once for as long as the site stays open in the tab: that is one visit, and a call less.
 * A page for pipelines counts once the server has said that it has them. Before that nothing is asked for it: there may be no such page.
 */
export function useCountedPages(pathname: string, known: boolean): void {
  const counted = React.useRef<string | null>(null);
  const visited = React.useRef(new Set<CountedPage>());
  const pipelines = useHasPipelines() === true;
  React.useEffect(() => {
    if (!known || counted.current === pathname) return;
    const page = countedPage(pathname);
    const missing = needsPipelines(page) && !pipelines;
    counted.current = missing ? null : pathname;
    if (!page || missing) return;
    if (getToken() === null) {
      if (visited.current.has(page)) return;
      visited.current.add(page);
    }
    count("page_read", { kind: page });
  }, [pathname, known, pipelines]);
}
