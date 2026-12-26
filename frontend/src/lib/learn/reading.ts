/** The page in two columns, for the drawing in the chapter on reading files. Made up: two short notices beside each other, line by line. */
export const COLUMNS = [
  ["The pool is closed", "all of August.", "The gym stays open", "as usual."],
  ["Dogs may use the", "garden until noon.", "Then they must stay", "on a lead."],
] as const;

/** What a reader gets out of it: straight across, as the lines lie on the page, or one column after the other. */
export const READ = [
  { name: "Straight across the page", text: COLUMNS[0].map((line, i) => `${line} ${COLUMNS[1][i]}`).join(" ") },
  { name: "Column by column", text: COLUMNS.flat().join(" ") },
] as const;
