"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { fileTitle } from "@/components/files/FileCover";
import { Button, buttonClass } from "@/components/ui/Button";
import { TrashIcon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { useAsk } from "@/lib/ask/AskContext";
import type { Conversation } from "@/lib/ask/conversations";
import { cn } from "@/lib/utils/cn";
import { formatWhen, plural } from "@/lib/utils/format";
import { focusHeading } from "./heading";

/** Shown before "Show all". */
const FIRST = 5;

/**
 * The conversations kept in this browser, newest first: open one to carry on, or
 * delete it. Beside an answer it lists the others, without the note or "Delete all".
 */
export function ConversationList({ beside }: { beside?: boolean }) {
  const { conversations, conversation, openConversation, deleteConversation, deleteAllConversations, busy } = useAsk();
  const toast = useToast();
  const [all, setAll] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const others = conversations.filter((c) => c.id !== conversation?.id);
  if (!others.length) return null;

  // Each of these takes away the row that was pressed: the keyboard carries on from
  // this list's heading, or from the page's when the list itself is gone.
  const open = (id: string) => {
    flushSync(() => openConversation(id));
    window.scrollTo({ top: 0 });
    focusHeading();
  };
  const remove = (id: string) => {
    flushSync(() => deleteConversation(id));
    toast("Conversation deleted");
    if (heading.current) heading.current.focus();
    else focusHeading();
  };
  const removeAll = () => {
    flushSync(() => { deleteAllConversations(); setConfirming(false); });
    toast("All conversations deleted");
    focusHeading();
  };

  return (
    <section aria-labelledby="conversations">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="conversations" ref={heading} tabIndex={-1} className={beside ? "text-lg font-extrabold" : "text-2xl font-extrabold tracking-[-0.02em]"}>
          Your conversations
        </h2>
        {!beside && !confirming && <Button variant="warn" size="sm" onClick={() => setConfirming(true)}>Delete all</Button>}
      </div>
      {!beside && <p className="mt-1 text-fg-muted">Kept in this browser only, and deleted when you sign out.</p>}
      {confirming && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card border border-border p-4">
          <p className="w-full font-bold">Delete all {plural(others.length, "conversation")}? They can’t be brought back.</p>
          <Button variant="danger" onClick={removeAll}>Delete all</Button>
          <Button variant="secondary" autoFocus onClick={() => setConfirming(false)}>Keep them</Button>
        </div>
      )}
      <ul className={cn("space-y-1", beside ? "mt-2" : "mt-4")}>
        {(all ? others : others.slice(0, FIRST)).map((c) => (
          <Entry key={c.id} conversation={c} disabled={busy} onOpen={() => open(c.id)} onDelete={() => remove(c.id)} />
        ))}
      </ul>
      {!all && others.length > FIRST && (
        <button type="button" className="chip mt-3" onClick={() => setAll(true)}>Show all {others.length}</button>
      )}
    </section>
  );
}

function Entry({ conversation: c, disabled, onOpen, onDelete }: { conversation: Conversation; disabled: boolean; onOpen: () => void; onDelete: () => void }) {
  const question = c.turns[0].question;
  const file = c.lookIn?.name ? fileTitle(c.lookIn.name) : null;
  return (
    <li className="group flex items-center gap-1 rounded-xl hover:bg-sunken">
      <button type="button" onClick={onOpen} disabled={disabled} className="min-w-0 flex-1 rounded-xl px-3 py-2.5 text-left disabled:cursor-not-allowed">
        <span dir="auto" className="line-clamp-2 break-words font-semibold">{question}</span>
        <span className="mt-0.5 block text-sm text-fg-muted">
          {plural(c.turns.length, "question")} · {formatWhen(c.at / 1000)}
          {file && <> · in <bdi dir="auto">{file}</bdi></>}
        </span>
      </button>
      <DeleteButton question={question} onConfirm={onDelete} />
    </li>
  );
}

/** Deleting takes two presses; moving away puts the button back. */
function DeleteButton({ question, onConfirm }: { question: string; onConfirm: () => void }) {
  const [armed, setArmed] = React.useState(false);
  return (
    <button
      type="button" onBlur={() => setArmed(false)} onClick={() => (armed ? onConfirm() : setArmed(true))}
      aria-label={`${armed ? "Really delete" : "Delete"} “${question}”`}
      className={armed
        ? buttonClass({ variant: "danger", size: "sm" }, "mr-1")
        // Out of the way until the row is pointed at, where there is a pointer to do so.
        : "mr-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-fg-muted transition-opacity hover:bg-surface hover:text-fg focus:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0"}
    >
      {armed ? "Really delete" : <TrashIcon />}
    </button>
  );
}
