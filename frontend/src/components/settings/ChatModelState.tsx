"use client";

import * as React from "react";
import { CheckIcon, MinusIcon, WarningIcon } from "@/components/ui/icons";
import { useAuth } from "@/lib/auth/AuthContext";
import { useSetup } from "@/lib/hooks/useSetup";
import { cn } from "@/lib/utils/cn";

const MARKS = {
  /** One answers. */
  answers: <CheckIcon className="text-success" />,
  /** One is chosen, and does not answer. */
  stopped: <WarningIcon className="text-warning" />,
  /** None is chosen. */
  none: <MinusIcon className="text-fg-muted" />,
} as const;

/** How the chat model stands, in one line at the top of every part of Settings: which one answers, or that none does, and what follows. */
export function StateLine({ state, name, title = false, children }: {
  state: keyof typeof MARKS; name: React.ReactNode;
  /** The name is the title of what follows. */
  title?: boolean;
  children: React.ReactNode;
}) {
  const Name = title ? "h2" : "span";
  return (
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className="grid h-7 shrink-0 place-items-center text-lg">{MARKS[state]}</span>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <Name className="min-w-0 max-w-full break-words font-display text-[1.375rem] leading-7">{name}</Name>
        <p className="min-w-0 text-fg-muted">{children}</p>
      </div>
    </div>
  );
}

/** The same line for everyone who is signed in, from how the server is set up. The part that has the models says it from what it asked itself. */
export function ChatModelState({ className }: { className?: string }) {
  const { setup, loading } = useSetup();
  const isAdmin = useAuth().user?.is_admin;
  if (!setup) return loading ? <div aria-hidden="true" className={cn("py-1.5", className)}><div className="waiting h-4 w-64 max-w-full" /></div> : null;
  const { chat_model: chat, left_out } = setup;
  const left = left_out.find(({ step }) => step === "answer");
  // What everyone reads here names no key. The admin reads the reason where it can be put right.
  const why = left?.reason === "chat_model_not_in_use" && (isAdmin ? " The reason is under Chat model." : chat?.fixed ? " The admin can see why." : " The admin can see why and put it right.");
  return (
    <div className={className}>
      {chat && !left ? <StateLine state="answers" name={chat.model}>writes every answer, through {chat.provider_label}.</StateLine>
        : chat && left?.reason === "not_offered_here" ? <StateLine state="none" name={chat.model}>is not offered where you are, so a question only brings up passages.</StateLine>
        : chat ? <StateLine state="stopped" name={chat.model}>cannot answer now, so a question only brings up passages.{why}</StateLine>
        : left?.reason === "chat_model_not_in_use" ? <StateLine state="stopped" name="The chosen model is not in use">Until that is put right, a question only brings up passages.{why}</StateLine>
        : <StateLine state="none" name="No chat model yet">Until there is one, a question only brings up passages.</StateLine>}
    </div>
  );
}
