/** One of the example's texts, for whoever has no file of their own at hand. `app/example/sample.txt` serves it as it is. */
export const SAMPLE = {
  address: "/example/sample.txt",
  name: "Apollo 11 report (sample).txt",
  about: "NASA’s report on the Apollo 11 flight.",
  /** The text answers each of these. */
  questions: ["How did the astronauts sleep on the Moon?", "Was dust a problem when they landed?", "Who flew on Apollo 11?"],
} as const;

export async function sampleFile(): Promise<File> {
  const answer = await fetch(SAMPLE.address);
  if (!answer.ok) throw new Error(`The sample did not come: ${answer.status}`);
  return new File([await answer.text()], SAMPLE.name, { type: "text/plain" });
}
