/**
 * What the server of this site is set to, as far as the build of the site knows it: so that the Privacy page can say it before
 * a browser has asked the server, and also to whoever runs no scripts, and so that the rooms for pipelines are there from the
 * first paint, or are no pages at all (next.config.ts).
 *
 * It is known where the site is built together with its server, as `vercel.json` does it: the site then asks the server at its
 * own address ("/"), that server is `src/api/hosted.py`, and both have the same environment. What neither names is set as that
 * file and `src/config.py` have it. Anywhere else the build knows nothing of the server, and this is null. In a browser the
 * server's own answer comes after it, and counts.
 */
export type ServerAsBuilt = { requiresSignIn: boolean; countsUsage: boolean; hasPipelines: boolean };

/** A setting was called otherwise once, and a server still reads it by its old name (`src/config.py`). */
const PREFIXES = ["RAG_", "VFR_"];

export function serverAsBuilt(env: Readonly<Record<string, string | undefined>> = process.env): ServerAsBuilt | null {
  if (env.NEXT_PUBLIC_API_BASE_URL !== "/") return null;
  const isOn = (name: string, byDefault = true) => !/^(?:0|off|f|false|n|no)$/i.test(PREFIXES.map((prefix) => env[prefix + name]).find((value) => value !== undefined)?.trim() || String(byDefault));
  return { requiresSignIn: isOn("AUTH__REQUIRED"), countsUsage: isOn("USAGE__COUNTED"), hasPipelines: isOn("PIPELINES__ENABLED", false) };
}
