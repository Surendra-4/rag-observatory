"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileCard } from "@/components/files/FileCard";
import { fileTitle } from "@/components/files/FileCover";
import { SearchBar } from "@/components/search/SearchBar";
import { PENDING_QUESTION } from "@/lib/ask/AskContext";
import { EXAMPLES } from "@/lib/example";

const ALL = "all";

/**
 * The real search bar, on example files. Choosing an example shows its answer;
 * a question of your own is kept and asked as soon as you have an account.
 */
export function HomeSearch() {
  const router = useRouter();
  const [text, setText] = React.useState("");
  const [lookIn, setLookIn] = React.useState(ALL);
  const [shown, setShown] = React.useState(0);

  const choose = (i: number) => { setShown(i); setText(EXAMPLES[i].question); };
  const submit = () => {
    const match = EXAMPLES.findIndex((e) => e.question === text.trim());
    if (match >= 0) return choose(match);
    try { window.sessionStorage.setItem(PENDING_QUESTION, text.trim()); } catch { /* storage blocked */ }
    router.push("/signup");
  };

  return (
    <>
      <div className="mx-auto mt-9 max-w-[52rem]">
        <SearchBar
          id="home-question" size="hero" value={text} onChange={setText} onSubmit={submit}
          placeholder="What would you like to know?" lookIn={lookIn} onLookIn={setLookIn}
          lookInOptions={[{ value: ALL, label: "Example files" }, ...EXAMPLES.map((e) => ({ value: e.file, label: fileTitle(e.file) }))]}
        />
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <span className="text-fg-muted">Try</span>
        {EXAMPLES.slice(0, 3).map((e, i) => (
          <button key={e.question} type="button" className="chip" aria-pressed={shown === i} onClick={() => choose(i)}>{e.question}</button>
        ))}
      </div>

      <ul aria-label="Example files" className="mt-12 grid grid-cols-2 gap-x-6 gap-y-8 text-left lg:grid-cols-4">
        {EXAMPLES.map((e, i) => (
          <li key={e.file}>
            <button type="button" onClick={() => choose(i)} className="block w-full rounded-card text-left" aria-label={`${fileTitle(e.file)}: ${e.question}`}>
              <FileCard name={e.file} highlighted={shown === i}>
                <p className="mt-2 text-[0.9375rem] leading-snug"><mark key={shown === i ? "on" : "off"} className={shown === i ? "marked" : "rounded bg-marker px-1 text-marker-fg"}>{e.answer}</mark> <span className="text-fg-muted">for “{e.question}”</span></p>
              </FileCard>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
