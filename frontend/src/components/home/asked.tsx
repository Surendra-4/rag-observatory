"use client";

import * as React from "react";
import { allAnswered, type Answered } from "./answered";

export type Choice = Pick<Answered, "id" | "question">;

interface Asked {
  /** The question on the card, with its answer and as much of its steps as the card needs (`forCard`). */
  asked: Answered;
  /** How many were asked before it. */
  turn: number;
  questions: readonly Choice[];
  /** The one that is on its way, if it is not here yet. */
  coming: string | null;
  failed: boolean;
  ask: (choice: Choice) => void;
  /** Whether someone has set out to read the example: the card is then at reading size, with the questions and what to do next. */
  reading: boolean;
  /** Said by whatever leads to the card. */
  read: () => void;
}

const Context = React.createContext<Asked | null>(null);

export function useAsked(): Asked {
  const asked = React.useContext(Context);
  if (!asked) throw new Error("This belongs inside AskedProvider.");
  return asked;
}

/** The words alone, so that a question typed without its question mark is still the same one. */
const plain = (question: string): string => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The question of the example that someone typed, if it is one of them. */
export const sameAs = (text: string, questions: readonly Choice[]): Choice | undefined => questions.find(({ question }) => plain(question) === plain(text));

/** Which question of the example is on show. The card shows it, and one that is typed at the foot of the page comes up there too. */
export function AskedProvider({ first, questions, children }: {
  /** Already asked when the page comes up. */
  first: Answered;
  questions: readonly Choice[];
  children: React.ReactNode;
}) {
  const [asked, setAsked] = React.useState(first);
  const [turn, setTurn] = React.useState(0);
  const [coming, setComing] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [reading, setReading] = React.useState(false);
  const read = React.useCallback(() => setReading(true), []);
  /** The one asked for last. The answer to another one that comes late is no longer wanted. */
  const wanted = React.useRef(first.id);

  // By the time someone chooses another question, it is here. If not, it is fetched again then, and said if that fails.
  React.useEffect(() => { allAnswered().catch(() => {}); }, []);

  const ask = React.useCallback(async ({ id }: Choice) => {
    wanted.current = id;
    setComing(id);
    setFailed(false);
    const next = id === first.id ? first : await allAnswered().then((all) => all.find((one) => one.id === id), (error: unknown) => {
      console.error("The answers of the example did not load.", error);
      return undefined;
    });
    if (wanted.current !== id) return;
    setComing(null);
    if (!next) return setFailed(true);
    setAsked(next);
    setTurn((turns) => turns + 1);
  }, [first]);

  const value = React.useMemo(
    () => ({ asked, turn, questions, coming, failed, ask: (choice: Choice) => void ask(choice), reading, read }),
    [asked, turn, questions, coming, failed, ask, reading, read],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
