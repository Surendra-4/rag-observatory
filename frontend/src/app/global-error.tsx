"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/*
 * Stands in for the whole page, frame and layout included, when one of those broke. So it uses nothing of theirs: its
 * colours are written out here (they are the ones of globals.css), its links load a page afresh, and the name is text.
 * The header is as high and as wide as the one of every page (TopBar), with the name in the same place. The rooms and the
 * account are not in it: which rooms there are and who is signed in is known by what broke.
 */

// Every page has a button for the rooms before the name in a narrow window, and up to a wider one where a server has the two rooms
// more (next.config.ts says at the build whether it has). Its place is left empty here, or the name would stand elsewhere.
const MENU_BELOW = process.env.PIPELINES_AS_BUILT === "yes" ? "62.49875rem" : "53.74875rem";

const STYLE = `
:root { color-scheme: light; --page: #fffcf7; --text: #1b1430; --soft: #564c5f; --line: #8f8590; --coral: #d63c16; --deep: #a82a0b; --on: #fff; --star: #ffe9d6; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme: dark; --page: #161020; --text: #f6efe6; --soft: #b8aebe; --line: #847896; --coral: #ff7a52; --deep: #ff9673; --on: #161020; --star: #4a2816; } }
:root[data-theme="dark"] { color-scheme: dark; --page: #161020; --text: #f6efe6; --soft: #b8aebe; --line: #847896; --coral: #ff7a52; --deep: #ff9673; --on: #161020; --star: #4a2816; }
body.broken { margin: 0; background: var(--page); color: var(--text); font: 1rem/1.55 var(--font-sans, system-ui), system-ui, sans-serif; font-synthesis: none; }
.broken .name, .broken h1 { font-family: var(--font-display, Georgia), Georgia, serif; font-weight: 400; }
.broken .wide, .broken main { box-sizing: border-box; width: 100%; max-width: 80.5rem; margin: 0 auto; padding: 0 1rem; }
.broken .name { display: flex; align-items: center; height: 3.5rem; font-size: 1rem; line-height: 1; letter-spacing: -.005em; }
.broken .name a { display: flex; align-items: center; gap: .59em; min-height: 2.75rem; border-radius: 6px; color: inherit; text-decoration: none; white-space: nowrap; }
.broken .name svg { width: 1.545em; height: 1.82em; }
.broken .rule { box-sizing: border-box; height: 6px; border: solid var(--coral); border-width: 3px 0 1px; }
.broken main { padding-top: 2.5rem; padding-bottom: 2rem; }
.broken h1 { margin: 0; font-size: 2.5rem; line-height: 1.1; letter-spacing: -.018em; }
@media (min-width: 23.4375rem) { .broken .name { font-size: 1.125rem; } }
@media (min-width: 40rem) { .broken .wide, .broken main { padding-left: 1.5rem; padding-right: 1.5rem; } .broken h1 { font-size: 3rem; } }
@media (min-width: 53.75rem) { .broken .name { height: 4.9375rem; font-size: 1.375rem; } }
@media (max-width: ${MENU_BELOW}) { .broken .name { padding-left: 2.25rem; } }
.broken h1 + p { margin: .5rem 0 0; color: var(--soft); }
.broken .ways { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 2rem; }
.broken .ways > * { box-sizing: border-box; min-height: 2.75rem; padding: .5rem 1.25rem; border: 1px solid var(--line); border-radius: 6px; background: none; color: inherit; font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
.broken .ways > a { display: inline-flex; align-items: center; }
.broken .ways > button { border-color: transparent; background: var(--coral); color: var(--on); }
.broken .ways > button:hover { background: var(--deep); }
.broken :focus-visible { outline: 2px solid var(--coral); outline-offset: 2px; }
`;

/** Drawing it again is enough for most things, and keeps files that wait to be sent. If it was tried before, the page is loaded afresh. */
let tried = false;

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [theme, setTheme] = useState<string>();
  useEffect(() => {
    console.error("[site error]", error);
    // Fetched only now: this page needs nothing of it, and stands also where it cannot be had.
    import("@/lib/pageErrors").then(({ tellOfPageError }) => tellOfPageError(error)).catch(() => {});
  }, [error]);
  useLayoutEffect(() => {
    try {
      setTheme(window.localStorage.getItem("rag_theme") ?? undefined);
    } catch { /* storage blocked: as the device has it */ }
  }, []);

  // Whoever uses the keys alone was on something that is gone now: they go on from the way out.
  const wayOut = useRef<HTMLButtonElement>(null);
  useEffect(() => wayOut.current?.focus(), []);

  const again = () => {
    if (tried) window.location.reload();
    else reset();
    tried = true;
  };
  return (
    <html lang="en" data-theme={theme}>
      <head>
        <title>Something broke on this page · The RAG Observatory</title>
        <style dangerouslySetInnerHTML={{ __html: STYLE }} />
      </head>
      <body className="broken">
        <header>
          <div className="wide">
            <div className="name">
              <a href="/" aria-label="The RAG Observatory home">
                <svg viewBox="0 0 34 40" aria-hidden="true">
                  <path d="M1 1H33V21C33 30 26 35.5 17 39 8 35.5 1 30 1 21Z" fill="var(--coral)" />
                  <path d="M6.6 23.2A10.4 10.4 0 0 1 11.2 14.6L16.2 23.2ZM15 12.9A10.4 10.4 0 0 1 27.4 23.2H20.9ZM6.6 25.4H27.4V27.4H6.6Z" fill="var(--on)" />
                  <path d="M10.6 3.6l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill="var(--star)" />
                </svg>
                The RAG Observatory
              </a>
            </div>
            <div className="rule" aria-hidden="true" />
          </div>
        </header>
        <main>
          {/* An alert, so that it is said at once to whoever cannot see that the page changed. */}
          <div role="alert">
            <h1>Something broke on this page</h1>
            <p>Your files are safe. Try again, or go to the home page.</p>
          </div>
          <div className="ways">
            <button type="button" ref={wayOut} onClick={again}>Try again</button>
            <a href="/">Home page</a>
          </div>
        </main>
      </body>
    </html>
  );
}
