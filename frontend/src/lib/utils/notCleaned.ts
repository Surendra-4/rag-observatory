import { plural } from "./format";

/** Said after "deleted" where the text may still lie on the server: in a stored index, the library's own files or the cache. `whose`: that of one file, or of several. */
export const notCleaned = (places: number, whose: "its" | "their"): string =>
  `${plural(places, "place", "places")} on the server could not be cleaned and may still hold ${whose} text. The server’s log says which.`;
