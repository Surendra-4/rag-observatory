import type { MetadataRoute } from "next";
import { absolute } from "@/lib/site";

// Written when the site is built, also in a static export.
export const dynamic = "force-static";

/**
 * The crawlers of search engines and of AI answer engines, by the names their owners give in their documentation. All of
 * them may read what everyone may. They are named because a crawler goes by the group with its own name, and so that
 * whoever wants to shut one out finds its line here.
 */
const WELCOME = [
  // Search. Applebot is behind Siri and Spotlight, Bingbot behind Copilot too.
  "Googlebot", "Bingbot", "Applebot",
  // Answers with a link to the page: their search indexes, and the visits they make while someone waits for an answer.
  "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User", "Amzn-SearchBot", "Amzn-User",
  // No crawler: it says what Google may do with what Googlebot read, in its Gemini apps and for its models. It stays
  // allowed so that those apps can answer from these pages, though Google's models may then learn from them too.
  "Google-Extended",
] as const;

/**
 * What collects text for models to learn from. These are turned away: the license of the site (MITNC-1.1, the file
 * LICENSE) reserves text and data mining. Applebot-Extended is no crawler: it says what may be done with what Applebot
 * read, so turning it away takes nothing from Siri and Spotlight.
 */
const TRAINING = ["GPTBot", "ClaudeBot", "Applebot-Extended", "Amazonbot", "CCBot"] as const;

/** A preview build is nobody's to find: it is the site as it may be some day, under an address that goes away. */
export default function robots(): MetadataRoute.Robots {
  if (process.env.VERCEL_ENV === "preview") return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: [
      ...["*", ...WELCOME].map((userAgent) => ({ userAgent, allow: "/", disallow: "/api/" })),
      ...TRAINING.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
    sitemap: absolute("/sitemap.xml"),
  };
}
