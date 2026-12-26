import { GLOSSARY } from "@/lib/learn/glossary";
import { NOT_KNOWN, rewordingOf } from "./StepFacts";

export { ServerFacts, rewordingsAdd, whyNoServerIndexes, type RewordingMethod, type Server } from "./StepFacts";

/** A way to reword a question by its plain name. A server newer than this page may use one that has none here. */
export const rewordingName = (method: string): string => {
  const known = rewordingOf(method);
  return known ? GLOSSARY[known.id].name : `A ${NOT_KNOWN}`;
};
