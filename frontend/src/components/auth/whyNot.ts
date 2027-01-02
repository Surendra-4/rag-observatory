import { ApiError } from "@/lib/api";

/** What is said of an address the app would not take. */
export const NOT_AN_ADDRESS = "That does not look like an email address. Check it and try again.";

/** What the app would not take of what was sent, by the names it was sent under (`details` of src/api/errors.py). */
export function refusedFields(e: unknown): string[] {
  if (!(e instanceof ApiError) || e.code !== "validation_error") return [];
  const errors = e.details?.errors as Array<{ loc?: string[] }> | undefined;
  return (errors ?? []).map((error) => error.loc?.at(-1) ?? "");
}

/**
 * What to say of something that failed: the app's own words, or `otherwise` where it had none, because its host answered
 * in its place or the page itself made a mistake. What that was goes to the console.
 */
export function whyNot(e: unknown, otherwise: string): string {
  if (e instanceof ApiError && !e.code.startsWith("http_")) return e.message;
  console.error(e);
  return otherwise;
}
