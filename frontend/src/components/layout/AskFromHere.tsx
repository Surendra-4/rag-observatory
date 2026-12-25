"use client";

import * as React from "react";
import { useLookIn } from "@/components/search/AppSearch";
import { Button } from "@/components/ui/Button";
import { SearchIcon } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Select } from "@/components/ui/Select";
import { useAsk } from "@/lib/ask/AskContext";
import { roomFor } from "@/lib/ask/question";

/** A question from any page, one press away. The answer opens in Ask; what is typed stays until it is asked. */
export function AskFromHere() {
  return (
    <Popover
      title="Ask your files" align="end" className="w-[25rem]"
      trigger={
        <button type="button" aria-label="Ask your files" title="Ask your files" className="grid h-11 w-11 shrink-0 place-items-center rounded text-lg transition-colors hover:bg-surface-raised hover:text-accent-text aria-expanded:text-accent-text">
          <SearchIcon />
        </button>
      }
    >
      {(close) => <Question onAsked={close} />}
    </Popover>
  );
}

function Question({ onAsked }: { onAsked: () => void }) {
  const { draft, setDraft, ask, busy } = useAsk();
  const { value, options, choose } = useLookIn();
  const field = React.useRef<HTMLInputElement>(null);
  const { count, refusal } = roomFor("question", draft);
  // After the panel has taken the focus for itself.
  React.useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <form
      role="search" className="mt-3 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!draft.trim() || refusal) return field.current?.focus();
        ask();
        onAsked();
      }}
    >
      <Field label="Question" htmlFor="header-question" hint={count} error={refusal}>
        <Input ref={field} id="header-question" value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off" dir="auto" enterKeyHint="search" placeholder="What would you like to know?" />
      </Field>
      <Field label="Look in" htmlFor="header-look-in">
        <Select id="header-look-in" value={value} onChange={(e) => choose(e.target.value)} options={options} />
      </Field>
      <Button type="submit" variant="ask" loading={busy} className="w-full">Ask</Button>
    </form>
  );
}
