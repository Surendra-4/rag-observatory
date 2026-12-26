import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryId } from "@/lib/learn/glossary";

const IDS = Object.keys(GLOSSARY) as GlossaryId[];

export type GroupId = (typeof GLOSSARY_GROUPS)[number]["id"];
/** The terms of a part of the glossary, in the order to show them. */
export const termsIn = (group: GroupId): GlossaryId[] => IDS.filter((id) => GLOSSARY[id].group === group);

/** "Top-k", "top k" and "top_k" are the same word to whoever looks for one. */
const plain = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, " ").trim();
/** Whether the usual term of an entry only says its plain name again. */
export const saysTheSame = (id: GlossaryId): boolean => plain(GLOSSARY[id].term) === plain(GLOSSARY[id].name);

/** The terms that go by these words, and after them the ones that only speak of them. None for no words. */
export function findTerms(words: string): GlossaryId[] {
  const wanted = plain(words);
  if (!wanted) return [];
  const named = IDS.filter((id) => plain(`${GLOSSARY[id].name} ${GLOSSARY[id].term} ${id}`).includes(wanted));
  return [...named, ...IDS.filter((id) => !named.includes(id) && plain(GLOSSARY[id].definition).includes(wanted))];
}
