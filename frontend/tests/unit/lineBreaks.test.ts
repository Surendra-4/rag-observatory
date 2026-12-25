import { describe, expect, it } from "vitest";
import { formatOf, forReading } from "@/components/files/lineBreaks";

const read = (lines: string[], format: string | null) => forReading(lines.join("\n"), format, 0)[1];

/** As a PDF gives it, with a sentence of the next line joined on by the server here and there. */
const MEMORY = [
  "How memory works",
  "Learning something is only the first step. To use it later you have to keep it, and then find it",
  "again. Psychologists call these three steps encoding, storage and retrieval. Encoding is turning what you see or hear into a memory. It works best when you think about",
  "what something means. Reading a sentence aloud ten times leaves less behind than",
  "explaining it once in your own words.",
];

/** A timetable as a PDF gives it: the cells of a row one after the other, with nothing but a space between them. */
const EXAMS = [
  "Subject Paper Date Start Minutes Room Calculator",
  "Biology Paper 1 11 May 2027 09:00 105 Sports Hall Yes",
  "Chemistry Paper 1 18 May 2027 09:00 105 Sports Hall Yes",
  "English Literature Paper 2 20 May 2027 13:30 135 Main Hall No",
  "Mathematics Paper 1 14 May 2027 09:00 90 Sports Hall No",
];

it("knows what read a file by its name, as the server would say it", () => {
  expect(["Memory.PDF", "a.txt", "b.log", "c.md", "scan.JPG", "table.csv"].map(formatOf)).toEqual(["pdf", "text", "text", "markdown", "image_ocr", "csv"]);
  // Pasted text, by the title it was given.
  expect(["Lecture 3", "Version 1.5 of the plan", null, undefined].map(formatOf)).toEqual([null, null, null, null]);
});

describe("a passage for reading", () => {
  it("loses the breaks that the width of the page had made, and keeps a heading on its own line", () => {
    expect(read(MEMORY, "pdf")).toBe(`How memory works\n${MEMORY.slice(1).join(" ")}`);
  });

  it("closes a word that was divided at the end of a line of a narrow column", () => {
    expect(read([
      "Results: Ranger IX was targeted to the more geo-",
      "logically interesting Alphonsus crater in the lunar ",
      "highlands, a possible site for recent volcanic activ-",
      "ity.",
    ], "pdf").replace(/ +/g, " ")).toBe("Results: Ranger IX was targeted to the more geo-logically interesting Alphonsus crater in the lunar highlands, a possible site for recent volcanic activ-ity.");
  });

  it("keeps the rows of a table apart, with the headings above them, and joins the text around it", () => {
    const above = ["The exams of this year are in May. Everyone sits at the desk with their own number, and the doors", "close five minutes before the start of each of these papers:"];
    const below = ["Bring two black pens to every exam. Phones stay in your bag, switched off, and bags stay at the", "front of the room until the end."];
    expect(read([...above, ...EXAMS, ...below], "pdf").split("\n")).toEqual([above.join(" "), ...EXAMS, below.join(" ")]);
    expect(read([EXAMS[1], EXAMS[2], EXAMS[4]], "text").split("\n")).toHaveLength(3);
  });

  it("tells a table from running text in a script without capitals too", () => {
    const planets = ["水星 0.330 4,879 5,429 3.7 4.3 4,222.6 57.9", "金星 4.87 12,104 5,243 8.9 10.4 2,802.0 108.2", "地球 5.97 12,756 5,514 9.8 11.2 24.0 149.6"];
    expect(read(planets, "pdf")).toBe(planets.join("\n"));
    // Apollo 11, with a date in every line.
    const story = ["अपोलो 11 ने 16 जुलाई 1969 को फ़्लोरिडा से उड़ान भरी, और उसमें तीन", "यात्री थे। 20 जुलाई 1969 को नील आर्मस्ट्रांग और बज़ एल्ड्रिन चंद्रमा पर", "उतरे, और 24 जुलाई 1969 को तीनों प्रशांत महासागर में लौट आए।"];
    expect(read(story, "pdf")).toBe(story.join(" "));
  });

  it("takes the second line of a long row back to it, and the end of a sentence that looks like a row", () => {
    expect(read([
      "Kosmos 60 never left its orbit around Earth, and what it had been sent to do was not said until",
      "12 March 1965. 57",
      "Voyager 1 5 September 1977 Titan IIIE-",
      "Centaur, passed Saturn 12 November 1980",
      "Voyager 2 20 August 1977 Titan IIIE, Jupiter, Saturn,",
      "Uranus 24 January 1986, Neptune 25 August 1989",
      "and out of the Solar System",
    ], "pdf").split("\n")).toEqual([
      "Kosmos 60 never left its orbit around Earth, and what it had been sent to do was not said until 12 March 1965. 57",
      "Voyager 1 5 September 1977 Titan IIIE- Centaur, passed Saturn 12 November 1980",
      "Voyager 2 20 August 1977 Titan IIIE, Jupiter, Saturn, Uranus 24 January 1986, Neptune 25 August 1989 and out of the Solar System",
    ]);
  });

  it("goes on joining sentences that are full of names and numbers", () => {
    const text = [
      "On 16 July 1969 Apollo 11 left Florida with Neil Armstrong, Edwin Aldrin and Michael Collins.",
      "Armstrong and Aldrin landed on 20 July 1969 in the Sea of Tranquility, and Collins",
      "stayed in orbit. On 24 July 1969 all three came down in the Pacific Ocean, 2,660 km from Wake",
      "Island, and USS Hornet took them up.",
    ];
    expect(read(text, "pdf")).toBe(text.join(" "));
  });

  it("puts no space where Chinese or Japanese goes on in the next line", () => {
    const lines = ["光合作用是植物、藻類和某些細菌利用葉綠素，在可見光的照射下，將二氧化碳和水", "轉化為儲存著能量的有機物，並釋放出氧氣的過程。"];
    expect(read(lines, "pdf")).toBe(lines.join(""));
    expect(forReading(lines.join("\n"), "pdf", lines[0].length + 1)).toEqual(lines);
    expect(read(["Photosynthesis is written 光合作用 in Chinese, and in Japanese 光合成", "as well: both begin with the character for light."], "pdf")).toContain("光合成 as well");
  });

  it("keeps the items of a list apart, and takes the end of a long one back to it", () => {
    expect(read(["Cassini:", " 1. cosmic dust analyzer (CDA)", " 2. visible and infrared mapping spectrometer ", "(VIMS)", " 3. imaging science system (ISS)", "• radar", "- a magnetometer"], "pdf").replace(/ +/g, " "))
      .toBe("Cassini:\n 1. cosmic dust analyzer (CDA)\n 2. visible and infrared mapping spectrometer (VIMS)\n 3. imaging science system (ISS)\n• radar\n- a magnetometer");
  });

  it("keeps the number of an item that stands alone in its line", () => {
    const list = ["4. infrared spectrometer for the atmosphere", "5.", "magnetometer, on a boom of two meters"];
    expect(read(list, "pdf")).toBe(list.join("\n"));
  });

  it("keeps empty lines, and with them the paragraphs of a text file", () => {
    const [one, two] = [["consideration, it has appeared to me that the question of the", "projectile must take precedence of that of the cannon."], ["Suffer me to say a word, here broke in J. T. Maston. Permission", "having been granted, he went on."]];
    expect(read([...one, "", ...two], "text")).toBe(`${one.join(" ")}\n\n${two.join(" ")}`);
    expect(read([...one, "", ...two], null)).toBe(`${one.join(" ")}\n\n${two.join(" ")}`); // pasted in
  });

  it("keeps the lines of a verse in a text file, and the headings of notes", () => {
    const verse = ["Shall I compare thee to a summer’s day?", "Thou art more lovely and more temperate:", "Rough winds do shake the darling buds of May,"];
    expect(read(verse, "text")).toBe(verse.join("\n"));
    const notes = ["Water, light and carbon dioxide are what a plant needs to live.", "## The two stages", "> Light first."];
    expect(read(notes, "markdown")).toBe(notes.join("\n"));
  });

  it.each(["csv", "xlsx", "docx", "json", "sqlite"])("keeps every line of a %s file, where each is a row or a paragraph", (format) => {
    const rows = ["Biology,Paper 1,2027-05-11,09:00,105,Sports Hall,Yes", "Chemistry,Paper 1,2027-05-18,09:00,105,Sports Hall,Yes"];
    expect(read(rows, format)).toBe(rows.join("\n"));
  });

  it("is divided where the stored one is, also after a break that has gone", () => {
    const text = "It was targeted to the more geo-\nlogically interesting crater of the two\nin the lunar highlands.";
    const carried = text.indexOf("in the lunar");
    expect(forReading(text, "pdf", carried)).toEqual(["It was targeted to the more geo-logically interesting crater of the two ", "in the lunar highlands."]);
    expect(forReading(text, "csv", carried)).toEqual([text.slice(0, carried), text.slice(carried)]);
  });

  it("does not take the end of a line, which is all that the passage before left of it, for a short one", () => {
    const text = "s as \nthe spacecraft approached the lunar surface. These \npictures were converted for live viewing on television.";
    expect(forReading(text, "pdf", 20).join("").replace(/ +/g, " ")).toBe("s as the spacecraft approached the lunar surface. These pictures were converted for live viewing on television.");
    expect(forReading(text, "pdf", 0)[1]).toMatch(/^s as \nthe spacecraft/);
    expect(forReading("(MIMI)\n 10. dual technique magnetometer (MAG)", "pdf", 6)).toEqual(["(MIMI)", "\n 10. dual technique magnetometer (MAG)"]);
  });
});
