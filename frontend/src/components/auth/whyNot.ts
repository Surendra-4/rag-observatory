import { ApiError } from "@/lib/api";

/**
 * What to say of something that failed: the app's own words, or `otherwise` where it had none, because its host answered
 * in its place or the page itself made a mistake. What that was goes to the console.
 */
export function whyNot(e: unknown, otherwise: string): string {
  if (e instanceof ApiError && !e.code.startsWith("http_")) return e.message;
  console.error(e);
  return otherwise;
}
