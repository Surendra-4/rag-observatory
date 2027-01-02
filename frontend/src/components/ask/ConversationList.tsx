"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { FileName } from "@/components/files/FileName";
import { Button } from "@/components/ui/Button";
import { TrashIcon } from "@/components/ui/icons";
import { PRESS_AGAIN } from "@/components/ui/ConfirmButton";
import { quietIfPressed } from "@/components/ui/quietFocus";
import { useSay, useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import { KEEP, type Conversation } from "@/lib/ask/conversations";
import type { SyncProblem } from "@/lib/ask/sync";
import { cn } from "@/lib/utils/cn";
import { formatWhen, plural } from "@/lib/utils/format";
import { focusHeading } from "./heading";

/** Said in place of "Kept with your account": with a problem that may not hold for all of them. */
const PROBLEMS: Record<SyncProblem, string> = {
  failed: "This list couldn’t be brought up to date, so it may differ from your other devices.",
  unreadable: "The server couldn’t open some of your conversations, so they may be missing here. Whoever runs the server can fix that.",
};

/** With this many or more, the list says that it has an end. */
const NEARLY_ALL = KEEP.conversations - 5;

/**
 * The account's conversations, newest first, the one on screen marked: open one to carry on, or delete it. Beside an
 * answer it is only the list, with word of a problem if there is one.
 */
export function ConversationList({ onOpened }: { onOpened?: () => void }) {
  const { asked, conversations, conversation, syncProblem, syncConversations, openConversation, deleteConversation, deleteAllConversations, busy } = useAsk();
  const toast = useToast();
  const [confirming, setConfirming] = React.useState(false);
  const [deletingAll, setDeletingAll] = React.useState(false);
  const [trying, setTrying] = React.useState(false);
  const list = React.useRef<HTMLElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const retry = React.useRef<HTMLButtonElement>(null);
  const keep = React.useRef<HTMLButtonElement>(null);
  const asker = React.useRef<HTMLButtonElement>(null);
  const questionId = React.useId();
  // To the safe answer when it is asked, and back to "Delete all" when the question goes and the button is there again.
  useFocusFollows(confirming, keep, asker);
  // With a problem an empty list would pass for having no conversations.
  if (!conversations.length && !syncProblem) return null;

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
    flushSync(() => { openConversation(id); onOpened?.(); });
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
    const pressed = document.activeElement;
    setTrying(true);
    await syncConversations();
    flushSync(() => setTrying(false));
    if (!retry.current) carryOn(pressed); // it worked, so the button is gone
  };

  return (
    <section ref={list} aria-labelledby="conversations" className="mt-6 flex min-h-0 flex-1 flex-col">
      <h2 id="conversations" ref={heading} tabIndex={-1} className="mx-5 mb-1.5 shrink-0 rounded font-sans text-sm font-medium text-fg-muted">Your conversations</h2>
      {conversations.length >= NEARLY_ALL && (
        <p className="mx-5 mb-2 shrink-0 text-[0.8125rem] leading-5 text-fg-muted">
          The latest {KEEP.conversations} are kept{conversations.length < KEEP.conversations ? `, and you have ${conversations.length}.` : ". The next new question deletes the oldest."}
        </p>
      )}
      <div className="ask-scroll px-3 pb-4">
        <ul className="space-y-0.5">
          {conversations.map((c) => (
            <Entry
              key={c.id} conversation={c} current={c.id === conversation?.id} disabled={busy}
              onOpen={() => open(c.id)} onDelete={() => remove(() => deleteConversation(c.id), "Conversation deleted")}
            />
          ))}
        </ul>
        {(!asked || syncProblem) && (
          <div className="mt-4 space-y-2.5 px-2 text-[0.8125rem] leading-5 text-fg-muted">
            <p role="status">
              {!syncProblem ? "Kept with your account, so they’re on every device you sign in to."
                : syncProblem === "failed" && !conversations.length ? "They couldn’t be loaded." : PROBLEMS[syncProblem]}
            </p>
            {syncProblem === "failed" && <Button ref={retry} variant="secondary" size="sm" loading={trying} onClick={() => void tryAgain()}>Try again</Button>}
            {confirming ? (
              <div
                role="group" aria-labelledby={questionId} className="space-y-2.5 border-t border-border pt-3"
                onKeyDown={(e) => { if (e.key === "Escape" && !deletingAll) { e.preventDefault(); setConfirming(false); } }}
              >
                <p id={questionId} className="text-sm font-semibold text-fg">Delete all your conversations, on every device? They can’t be brought back.</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="danger" size="sm" loading={deletingAll} onClick={() => void removeAll()} className="!px-3"><TrashIcon />Delete all conversations</Button>
                  <Button ref={keep} variant="secondary" size="sm" disabled={deletingAll} onClick={() => setConfirming(false)}>Keep them</Button>
                </div>
              </div>
            // Also with none in sight, when some do not open: this is the way to be rid of those.
            ) : (conversations.length > 0 || syncProblem === "unreadable") && (
              <button ref={asker} type="button" onClick={() => setConfirming(true)} className="link relative text-fg before:absolute before:-inset-x-2 before:-inset-y-3">Delete all</button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Entry({ conversation: c, current, disabled, onOpen, onDelete }: { conversation: Conversation; current: boolean; disabled: boolean; onOpen: () => void; onDelete: () => Promise<unknown> }) {
  const question = c.turns[0].question;
  const [deleting, setDeleting] = React.useState(false);
  const remove = async () => {
    setDeleting(true);
    await onDelete();
    setDeleting(false); // still here: it could not be deleted
  };
  return (
    <li className={cn("group relative rounded transition-colors", current ? "bg-accent-soft" : "hover:bg-sunken/70")}>
      <button type="button" aria-current={current || undefined} onClick={onOpen} disabled={disabled} className="block w-full rounded px-2 pb-2 pt-[0.5625rem] text-start [@media(hover:none)]:pe-11 disabled:cursor-not-allowed">
        <span dir="auto" className={cn("line-clamp-2 text-balance break-words text-[0.9375rem] leading-5", current && "font-semibold text-accent-text")}>{question}</span>
        <span className="mt-0.5 block text-[0.8125rem] leading-[1.125rem] text-fg-muted">
          {plural(c.turns.length, "question")} · {formatWhen(c.at / 1000)}
          {c.lookIn?.name && <> · in <FileName name={c.lookIn.name} /></>}
        </span>
      </button>
      {/* Out of the way until the row is pointed at, where there is a pointer to do so. */}
      <span className="absolute bottom-1 end-1 focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">
        <Delete about={`“${question}”`} loading={deleting} onConfirm={() => void remove()} />
      </span>
    </li>
  );
}

/** As `ConfirmButton`, but a picture until it is pressed: a column of the same word is more than the questions beside it. */
function Delete({ about, loading, onConfirm }: { about: string; loading: boolean; onConfirm: () => void }) {
  const [armed, setArmed] = React.useState(false);
  const say = useSay();
  React.useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 8000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      size="sm" variant={armed ? "danger" : "ghost"} loading={loading} aria-label={`${armed ? "Delete conversation" : "Delete"} ${about}`} title={armed ? undefined : "Delete"}
      className={armed ? "!min-h-7 !px-2.5 before:!-inset-y-2" : "!border-transparent !px-2 text-base text-fg-muted hover:text-fg"} onBlur={() => setArmed(false)}
      onKeyDown={(e) => { if (e.key === "Escape" && armed) { e.preventDefault(); setArmed(false); } }}
      onClick={(e) => {
        if (armed && e.detail > 1) return; // the second half of a double click
        if (armed) onConfirm();
        else { e.currentTarget.focus({ preventScroll: true }); quietIfPressed(); say(PRESS_AGAIN); } // as in `ConfirmButton`: the focus for Safari, the words for a screen reader
        setArmed(!armed);
      }}
    >
      <TrashIcon />{armed && "Delete conversation"}
    </Button>
  );
}
