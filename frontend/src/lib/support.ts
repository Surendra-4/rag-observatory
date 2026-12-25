/*
 * The ways to give something to the site. Each is there once it is set when the site is built. With none set there is no
 * Support page, and nothing that leads to one. The site has no more of it than the way: it takes no payment, and is told of none.
 */

export const SUPPORT = "/support";

export interface Upi {
  /** Where the money goes, as "name@bank". */
  id: string;
  /** The name that an app shows for it, which is the one the bank has. */
  name: string;
}

export interface WaysToGive {
  /** The address of a page at GitHub Sponsors. */
  github: string | null;
  upi: Upi | null;
}

/** The ways that are set, or null where none is. A setting that cannot be right stops the build, before it can lead anybody's money astray. */
export function waysToGive(): WaysToGive | null {
  // Each name is written out: the build puts the value in its place, also in what a browser loads.
  const github = process.env.NEXT_PUBLIC_GITHUB_SPONSORS_URL?.trim() || null;
  const id = process.env.NEXT_PUBLIC_UPI_ID?.trim() || null;
  const name = process.env.NEXT_PUBLIC_UPI_NAME?.trim() || null;
  if (github && !/^https:\/\/github\.com\/sponsors\/[\w-]+$/.test(github)) throw new Error("NEXT_PUBLIC_GITHUB_SPONSORS_URL has to look like https://github.com/sponsors/NAME");
  if (id && !/^[\w.-]+@[a-z][a-z\d]*$/i.test(id)) throw new Error("NEXT_PUBLIC_UPI_ID has to look like NAME@BANK");
  if (!id !== !name) throw new Error("NEXT_PUBLIC_UPI_ID and NEXT_PUBLIC_UPI_NAME belong together: set both, or neither");
  return github || id ? { github, upi: id && name ? { id, name } : null } : null;
}
