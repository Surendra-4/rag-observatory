/** What was caught, as an Error: JavaScript lets anything be thrown. */
export const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));
