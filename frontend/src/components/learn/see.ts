import type { StepId } from "@/lib/learn/steps";
import { signUpFor, type Way } from "./Part";

type Ways = { own: Way; visitor: Way };

/** The home page answers a question for everyone, with every step of the answer. */
const EXAMPLE: Way = { href: "/#example", text: "See it in an example" };

const PASSAGES = { own: { href: "/files", text: "See your passages" }, visitor: signUpFor("/files", "Sign up to see your own passages") };
const VECTORS = { own: { href: "/indexes", text: "See your vectors" }, visitor: signUpFor("/indexes", "Sign up to see your own vectors") };
const ANSWERS: Ways = { own: { href: "/ask", text: "Ask and open “How this answer was made”" }, visitor: EXAMPLE };

/** Where a step can be seen at work. Those of an answer are all opened on Ask. */
const SEE: Partial<Record<StepId, Ways>> = {
  read: PASSAGES, cut: PASSAGES, embed: VECTORS, store: PASSAGES, question_vector: { ...VECTORS, visitor: EXAMPLE },
};

export const seeStep = (id: StepId): Ways => SEE[id] ?? ANSWERS;
