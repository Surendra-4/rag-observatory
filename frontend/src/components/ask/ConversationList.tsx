"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { fileTitle } from "@/components/files/FileCover";
import { Button, buttonClass } from "@/components/ui/Button";
import { TrashIcon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import type { Conversation } from "@/lib/ask/conversations";
import type { SyncProblem } from "@/lib/ask/sync";
import { cn } from "@/lib/utils/cn";
import { formatWhen, plural } from "@/lib/utils/format";
import { focusHeading } from "./heading";

/** Shown before "Show all". */
const FIRST = 5;

/** Said in place of "Kept with your account": with a problem that may not hold for all of them. */
const PROBLEMS: Record<SyncProblem, string> = {
  failed: "This list couldn’t be brought up to date, so it may differ from your other devices.",
  unreadable: "The server couldn’t open some of your conversations, so they may be missing here. Whoever runs the server can fix that.",
};

/**
 * The account's conversations, newest first: open one to carry on, or delete it.
 * Beside an answer it lists the others, without the note or "Delete all".
 */
export function ConversationList({ beside }: { beside?: boolean }) {
  const { conversations, conversation, syncProblem, syncConversations, openConversation, deleteConversation, deleteAllConversations, busy } = useAsk();
  const toast = useToast();
  const [all, setAll] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [deletingAll, setDeletingAll] = React.useState(false);
  const [trying, setTrying] = React.useState(false);
  const list = React.useRef<HTMLElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const retry = React.useRef<HTMLButtonElement>(null);
  const others = conversations.filter((c) => c.id !== conversation?.id);
  // With a problem an empty list would pass for having no conversations.
  if (!others.length && (beside || !syncProblem)) return null;

  // Each of these takes away what was pressed: the keyboard carries on from this
  // list's heading, or from the page's when the list itself is gone. Not if the
  // person has moved on while the server was answering: then it stays with them.
  // `pressed` is where the keyboard was at the press, which in a browser that
  // does not focus what the mouse presses is somewhere else, and stays theirs.
  const carryOn = (pressed: Element | null) => {
    const at = document.activeElement;
    const stillThere = !at || at === document.body || !at.isConnected || (at === pressed && !!list.current?.contains(at));
    if (!stillThere) return;
    if (heading.current) heading.current.focus();
    else focusHeading();
  };
  const open = (id: string) => {
    flushSync(() => openConversation(id));
    window.scrollTo({ top: 0 });
    focusHeading();
  };
  /** Said only once the server has done it: until then they are still there, on every device. Whether it has. */
  const remove = async (work: () => Promise<void>, done: string): Promise<boolean> => {
    const pressed = document.activeElement;
    try {
      await work();
    } catch (e) {
      toast(e instanceof ApiError && !e.unanswered ? e.message : "The server didn’t answer, so that may not be deleted yet. Try again.", "problem");
      return false;
    }
    toast(done);
    carryOn(pressed);
    return true;
  };
  const removeAll = async () => {
    setDeletingAll(true);
    const gone = await remove(deleteAllConversations, "All conversations deleted");
    setDeletingAll(false);
    if (gone) setConfirming(false); // if not, the question stays: it can be answered again, or taken back
  };
  const tryAgain = async () => {
    if (trying) return;
    const pressed = document.activeElement;
    setTrying(true);
    await syncConversations();
    flushSync(() => setTrying(false));
    if (!retry.current) carryOn(pressed); // it worked, so the button is gone
  };

  return (
    <section ref={list} aria-labelledby="conversations">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="conversations" ref={heading} tabIndex={-1} className={beside ? "text-lg font-extrabold" : "text-2xl font-extrabold tracking-[-0.02em]"}>
          Your conversations
        </h2>
        {/* Also with none in sight, when some do not open: this is the way to be rid of those. */}
        {!beside && !confirming && (others.length > 0 || syncProblem === "unreadable") && <Button variant="warn" size="sm" onClick={() => setConfirming(true)}>Delete all</Button>}
      </div>
      {!beside && (
        <p role="status" className="mt-1 text-fg-muted">
          {!syncProblem ? "Kept with your account, so they’re on every device you sign in to."
            : syncProblem === "failed" && !others.length ? "They couldn’t be loaded." : PROBLEMS[syncProblem]}
          {syncProblem === "failed" && <>{" "}<button ref={retry} type="button" className="link text-fg" aria-busy={trying || undefined} onClick={() => void tryAgain()}>{trying ? "Trying again" : "Try again"}</button></>}
        </p>
      )}
      {confirming && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card border border-border p-4">
          <p className="w-full font-bold">Delete all your conversations, on every device? They can’t be brought back.</p>
          <Button variant="danger" loading={deletingAll} onClick={() => void removeAll()}>Delete all</Button>
          <Button variant="secondary" autoFocus disabled={deletingAll} onClick={() => setConfirming(false)}>Keep them</Button>
        </div>
      )}
      <ul className={cn("space-y-1", beside ? "mt-2" : "mt-4")}>
        {(all ? others : others.slice(0, FIRST)).map((c) => (
          <Entry key={c.id} conversation={c} disabled={busy} onOpen={() => open(c.id)} onDelete={() => remove(() => deleteConversation(c.id), "Conversation deleted")} />
        ))}
      </ul>
      {!all && others.length > FIRST && (
        <button type="button" className="chip mt-3" onClick={() => setAll(true)}>Show all {others.length}</button>
      )}
    </section>
  );
}

function Entry({ conversation: c, disabled, onOpen, onDelete }: { conversation: Conversation; disabled: boolean; onOpen: () => void; onDelete: () => Promise<unknown> }) {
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
function DeleteButton({ question, onConfirm }: { question: string; onConfirm: () => Promise<unknown> }) {
  const [armed, setArmed] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const press = async () => {
    if (deleting) return;
    if (!armed) return setArmed(true);
    setDeleting(true);
    await onConfirm();
    setDeleting(false); // still here: it could not be deleted
    setArmed(false);
  };
  return (
    <button
      type="button" onBlur={() => setArmed(false)} onClick={() => void press()} aria-busy={deleting || undefined}
      aria-label={`${deleting ? "Deleting" : armed ? "Really delete" : "Delete"} “${question}”`}
      className={armed || deleting
        ? buttonClass({ variant: "danger", size: "sm" }, "mr-1")
        // Out of the way until the row is pointed at, where there is a pointer to do so.
        : "mr-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-fg-muted transition-opacity hover:bg-surface hover:text-fg focus:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0"}
    >
      {deleting ? "Deleting" : armed ? "Really delete" : <TrashIcon />}
    </button>
  );
}
