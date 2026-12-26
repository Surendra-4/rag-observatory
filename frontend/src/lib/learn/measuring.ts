/**
 * The two made-up examples on which the chapters on measuring work every metric out: one search, and one answer. The numbers in
 * their sentences come from here and are worked out here, so that none is typed. The definitions are those of the Evaluate room
 * (`lib/evaluate/words.ts`) and of the server (`src/evaluation`).
 */

/** One question, asked of a made-up lease. */
export const ASKED = "How much is the deposit, and when do I get it back?";

/** How much a marked place helps: 3 answers the question, 2 helps, 1 touches it. */
type Degree = 1 | 2 | 3;
/** The beginning of a passage. What somebody marked in it as right stands between the other two. */
type Passage = { before?: string; marked?: string; after?: string; degree?: Degree };

/** What the search brought back, in its order. */
export const FOUND: readonly Passage[] = [
  { before: "The rent is due on the first of each month." },
  { before: "Rent and deposit. ", marked: "The deposit is two months’ rent, paid before you move in.", after: " It is kept in an account of its own.", degree: 3 },
  { before: "Pets are welcome. Dogs must be kept on a lead in the yard." },
  { before: "On the last day the rooms are looked at together. ", marked: "The deposit is paid back within two weeks of that, less the cost of damage.", degree: 2 },
  { before: "The lease ends after two years, unless one side objects." },
];
/** A place that is right too, and that none of the five holds. */
export const MISSED = { marked: "The keys have to be handed over first.", degree: 1 } as const satisfies Passage;

export const wordsOf = ({ before = "", marked = "", after = "" }: Passage): string => `${before}${marked}${after}`;
/** What the drawing says beside a passage. */
export const verdictOn = ({ degree, missed }: Passage & { missed?: boolean }): string => (degree ? `${missed ? "Not found" : "Right"}, degree ${degree}` : "Not right");

/** The statements of the answer that was written and of the right one, and the passage that says each. */
export const STATEMENTS: readonly { text: string; given: boolean; right: boolean; passage?: number }[] = [
  { text: "The deposit is two months’ rent.", given: true, right: true, passage: 2 },
  { text: "It is paid before you move in.", given: true, right: true, passage: 2 },
  { text: "It is paid back within two weeks of the last day.", given: true, right: true, passage: 4 },
  { text: "The deposit earns interest.", given: true, right: false },
  { text: "The cost of damage is taken off.", given: false, right: true, passage: 4 },
  { text: "The keys have to be handed over first.", given: false, right: true },
];

// ---- The search ---------------------------------------------------------- //

/** Every passage of the example has this many characters, and every marked place this many. */
const PASSAGE = 500;
const MARK = 150;
/** The length of the prompt that "Found within a prompt" fills. */
const PROMPT = 1500;

const K = FOUND.length;
const places = FOUND.flatMap(({ degree }, i) => (degree ? [{ place: i + 1, degree }] : []));
const marks = places.length + 1;
const sum = (values: readonly number[]): number => values.reduce((all, one) => all + one, 0);

const recall = places.length / marks;
const precision = places.length / K;

/** How much of its degree a passage gives at a place. */
const weight = (place: number): number => 1 / Math.log2(place + 1);
function ndcg(gain: (degree: Degree) => number): number {
  const best = [...places.map(({ degree }) => degree), MISSED.degree].sort((a, b) => b - a);
  return sum(places.map(({ place, degree }) => gain(degree) * weight(place))) / sum(best.map((degree, i) => gain(degree) * weight(i + 1)));
}

/** By 1.96 standard errors: how far a share that was counted over so many questions may be off, in points of a hundred. */
const giveOrTake = (share: number, questions: number): number => Math.round(1960 * Math.sqrt((share * (1 - share)) / questions)) / 10;
const SHARE = 0.8;

// ---- The answer ---------------------------------------------------------- //

const given = STATEMENTS.filter((one) => one.given);
const right = STATEMENTS.filter((one) => one.right);
const both = given.filter((one) => one.right).length;
/** How alike each question that was written back from an answer is to the one that was asked. */
const ALIKE = [0.92, 0.88, 0.81] as const;

const useful = places.map(({ place }, i) => (i + 1) / place);

/** Of 100 answers: how many the judge passes, how many a person does, and on how many they agree. */
const JUDGE = { passes: 80, person: 82, agree: 86 } as const;
const byChance = (JUDGE.passes * JUDGE.person + (100 - JUDGE.passes) * (100 - JUDGE.person)) / 100;

/** What the chapters quote, as `{worked/recall:share}`. */
export const WORKED = {
  passage_chars: PASSAGE, sent_chars: K * PASSAGE, marked_chars: marks * MARK, marked_sent_chars: places.length * MARK, prompt_chars: PROMPT,
  recall, precision,
  within_a_prompt: places.filter(({ place }) => place * PASSAGE <= PROMPT).length / marks,
  highest_precision: 1 / K,
  f1: (2 * precision * recall) / (precision + recall),
  prompt_precision: (places.length * MARK) / (K * PASSAGE),
  prompt_iou: (places.length * MARK) / (K * PASSAGE + marks * MARK - places.length * MARK),
  mrr: 1 / places[0].place,
  map: sum(useful) / marks,
  ndcg: ndcg((degree) => degree), ndcg_by_powers: ndcg((degree) => 2 ** degree - 1),
  weight_second: weight(2), weight_fourth: weight(4),
  give_or_take_20: giveOrTake(SHARE, 20), give_or_take_50: giveOrTake(SHARE, 50), give_or_take_100: giveOrTake(SHARE, 100), give_or_take_400: giveOrTake(SHARE, 400),

  faithfulness: given.filter(({ passage }) => passage).length / given.length,
  noise: given.filter((one) => !one.right && one.passage).length / given.length, noise_if_misled: 1 / given.length,
  answer_correctness: both / (both + (given.length - both + right.length - both) / 2),
  context_recall: right.filter(({ passage }) => passage).length / right.length,
  context_precision: sum(useful) / useful.length,
  alike_first: ALIKE[0], alike_second: ALIKE[1], alike_third: ALIKE[2], answer_relevancy: Math.round((sum(ALIKE) / ALIKE.length) * 1000) / 1000,
  /** "Two weeks" beside "within two weeks". */
  word_f1: (2 * 2) / (2 + 3),
  /** The example of the paper that the two metrics are from: three statements with two, one and three citations. The second is not supported, and one citation of the third adds nothing. */
  citation_recall: 2 / 3, citation_precision: 4 / 6,
  declined_rightly: 8 / 10, declined_wrongly: 4 / 40,
  judge_passes: JUDGE.passes, person_passes: JUDGE.person, both_agree: JUDGE.agree, agree_by_chance: Math.round(byChance), kappa: (JUDGE.agree - byChance) / (100 - byChance),
} as const;
