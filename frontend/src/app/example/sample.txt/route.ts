import { readFile } from "node:fs/promises";
import path from "node:path";

/** The example's mission report, for whoever has no file at hand (lib/example/sample.ts). Written once, when the site is built. */
export const dynamic = "force-static";

export async function GET() {
  const text = await readFile(path.join(process.cwd(), "src/content/example/sources/apollo-11-report.txt"), "utf8");
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
