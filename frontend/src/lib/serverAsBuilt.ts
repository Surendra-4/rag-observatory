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

type Env = Readonly<Record<string, string | undefined>>;

const builtTogether = (env: Env): boolean => env.NEXT_PUBLIC_API_BASE_URL === "/";
const setTo = (env: Env, name: string): string => PREFIXES.map((prefix) => env[prefix + name]).find((value) => value !== undefined)?.trim() ?? "";
const isOn = (env: Env, name: string, byDefault = true): boolean => !/^(?:0|off|f|false|n|no)$/i.test(setTo(env, name) || String(byDefault));

export function serverAsBuilt(env: Env = process.env): ServerAsBuilt | null {
  if (!builtTogether(env)) return null;
  return { requiresSignIn: isOn(env, "AUTH__REQUIRED"), countsUsage: isOn(env, "USAGE__COUNTED"), hasPipelines: isOn(env, "PIPELINES__ENABLED", false) };
}

/** What the sign-in pages show of the server's settings, as the answer to `getProviders` says it a moment later. */
export type SignInAsBuilt = { google: boolean; github: boolean; confirms: boolean; counts: boolean };

/**
 * The same for the ways to sign in. Without it their buttons came in over the form when the server had answered, and moved the
 * field somebody was about to press. Of the two halves that the server wants of each app only the public one is looked at: the
 * build of the site has no business with a secret.
 */
export function signInAsBuilt(env: Env = process.env): SignInAsBuilt | null {
  if (!builtTogether(env)) return null;
  return {
    google: setTo(env, "AUTH__GOOGLE_CLIENT_ID") !== "", github: setTo(env, "AUTH__GITHUB_CLIENT_ID") !== "",
    confirms: isOn(env, "AUTH__REQUIRED") && setTo(env, "AUTH__SMTP_HOST") !== "", counts: isOn(env, "USAGE__COUNTED"),
  };
}
