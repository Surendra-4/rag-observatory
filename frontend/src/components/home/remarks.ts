/**
 * What there is to see in what the two searches found, for each question of the example. This is said of the example
 * only, not of searching: `tests/unit/homeRemarks.test.ts` holds every one of these against the steps.
 */
export const REMARKS: Readonly<Record<string, string>> = {
  food: "The answer is in passages that never say “food”. They say rations, brandy, a first meal. Meaning search found all three, and word search none of them.",
  sleep: "Both found the passage with most of the answer: meaning search put it first, word search third. Word search put the end of the table first, because it says “astronauts” and “Moon”.",
  voyager: "Word search put the top of the table first, because its headings say “Launched” and “Rocket”. The row with Voyager 1 came third there, and second in meaning search.",
  water: "Both put the novel first. Only word search found the spacecraft that discovered water on the Moon, in place 5.",
  "milky-way": "Both found the passage with the answer: meaning search in place 1, word search in place 3.",
};
