/** What Chromium, Safari and Firefox say when code met something that was not there. It names our code, and helps nobody who reads it on a page. */
const OF_THE_ENGINE = /^(?:cannot (?:read|set|destructure|access|convert)|can't (?:access|convert)|(?:undefined|null) is not)\b|\bis (?:not (?:a function|iterable|defined|an object|a constructor)|null|undefined)\b/i;

/**
 * What was caught, as an Error with words for a person: JavaScript lets anything be thrown. An answer of the server that has not
 * the shape it should have breaks our own code, and then the page says so in place of the browser. That goes to the console.
 */
export function asError(e: unknown): Error {
  if (!(e instanceof Error)) return new Error(String(e));
  if (!(e instanceof TypeError || e instanceof ReferenceError) || !OF_THE_ENGINE.test(e.message)) return e;
  console.error("What came could not be read.", e);
  return new Error("What the server sent could not be read. Load the page again. If that does not help, tell whoever runs the site.", { cause: e });
}
