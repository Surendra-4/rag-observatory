import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { EMBED_LIMITS } from "@/lib/api/lab";
import { HISTORY_LIMITS } from "@/lib/ask/AskContext";
import { QUESTION_CHARS, roomFor, TITLE_CHARS } from "@/lib/ask/question";

const inServer = (file: string, name: string) =>
  Number(readFileSync(path.resolve(__dirname, "../../../src", file), "utf8").match(new RegExp(`^${name} = ([\\d_]+)`, "m"))![1].replaceAll("_", ""));

it("a question may be as long here as on the server, wherever it is asked", () => {
  expect([QUESTION_CHARS, EMBED_LIMITS.chars, HISTORY_LIMITS.questionChars]).toEqual(Array(3).fill(inServer("api/schemas.py", "QUESTION_CHARS")));
});

it("a title of the most characters is one the server takes, whatever they are", () => {
  const most = JSON.stringify({ document_name: "😀".repeat(TITLE_CHARS) });
  expect(new TextEncoder().encode(most).length).toBeLessThan(inServer("metadata.py", "METADATA_BYTES"));
});

it.each([
  ["", null, null],
  ["a".repeat(1800), null, null],
  ["😀".repeat(1000), null, null], // 2,000 for JavaScript, 1,000 for a person and for the server
  ["a".repeat(1801), "1,801 of 2,000 characters", null],
  [`\n${"a".repeat(2000)}  `, "2,000 of 2,000 characters", null],
  ["a".repeat(2001), "2,001 of 2,000 characters", "A question can have at most 2,000 characters. Shorten it to ask it."],
])("says how much room is left only near the end, and why a longer one is not sent (%#)", (text, count, refusal) => {
  expect(roomFor("question", text)).toEqual({ count, refusal });
});
