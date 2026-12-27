"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/*
 * Stands in for the whole page, frame and layout included, when one of those broke. So it uses nothing of theirs: its
 * colours are written out here (they are the ones of globals.css), its links load a page afresh, and the name is text.
 */
const STYLE = `
:root { color-scheme: light; --page: #fffcf7; --text: #1b1430; --soft: #564c5f; --line: #8f8590; --coral: #d63c16; --deep: #a82a0b; --on: #fff; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme: dark; --page: #161020; --text: #f6efe6; --soft: #b8aebe; --line: #847896; --coral: #ff7a52; --deep: #ff9673; --on: #161020; } }
:root[data-theme="dark"] { color-scheme: dark; --page: #161020; --text: #f6efe6; --soft: #b8aebe; --line: #847896; --coral: #ff7a52; --deep: #ff9673; --on: #161020; }
body.broken { margin: 0; background: var(--page); color: var(--text); font: 1rem/1.55 var(--font-sans, system-ui), system-ui, sans-serif; font-synthesis: none; }
.broken .name, .broken h1 { font-family: var(--font-display, Georgia), Georgia, serif; font-weight: 400; }
.broken main { box-sizing: border-box; min-height: 100vh; max-width: 32rem; margin: 0 auto; padding: 2rem 1.5rem; display: flex; flex-direction: column; justify-content: center; }
.broken .name { display: flex; align-items: center; gap: .8125rem; margin: 0 0 2.5rem; padding-bottom: 1.25rem; border-bottom: 3px double var(--coral); font-size: 1.375rem; line-height: 1; }
.broken h1 { margin: 0; font-size: 2.5rem; line-height: 1.1; letter-spacing: -.018em; }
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
        <title>This page stopped working · The RAG Observatory</title>
        <style dangerouslySetInnerHTML={{ __html: STYLE }} />
      </head>
      <body className="broken">
        <main>
          <p className="name"><img src="/icon.svg" alt="" width={40} height={40} />The RAG Observatory</p>
          {/* An alert, so that it is said at once to whoever cannot see that the page changed. */}
          <div role="alert">
            <h1>This page stopped working</h1>
            <p>Your files are safe. Try again, or go to the home page.</p>
          </div>
          <div className="ways">
            <button type="button" ref={wayOut} onClick={again}>Try again</button>
            {/* With a place on it, or whoever is signed in is sent on to Ask, whose frame may be what broke. */}
            <a href="/#top">Home page</a>
          </div>
        </main>
      </body>
    </html>
  );
}
