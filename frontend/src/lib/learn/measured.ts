/**
 * Every number that a text gives as measured, in the sentence it stands in. They are all here, so that nobody has to look
 * for them after a change to the lab's code or to the settings it starts with: measure again, and write the new number
 * here. The other texts hold no measured number of their own, which `tests/unit/learn.test.ts` checks.
 *
 * Measured in December 2026, asking for 10 results. The passages were real ones and the vectors made as in
 * `lib/lab/synthetic.ts`. The lab's own code ran in Node. Where a sentence names FAISS or a million vectors it was FAISS
 * 1.16 with one thread and the lab's starting settings, except that "over 99%" took 40 candidates while searching for
 * 20,000 vectors and 200 for a million.
 */
export const MEASURED = {
  // ---- With the settings the lab starts with. They change when those do. ---- //
  /** What Clusters finds. Cells searched: what the lab suggests for 1,000 passages. */
  clustersFound: "In our test with 1,000 passages, searching 9 of 32 cells found 96% of the true nearest.",
  /** What that takes: the centers and what lies in the cells. The same run. */
  clustersCompared: "In our test with 1,000 passages, searching 9 of 32 cells took 386 comparisons.",
  /** What Compressed finds by its codes alone, and with as many re-checked as the lab suggests. */
  compressedFound: "In our test with 1,000 passages it found 71% of the true nearest, and all of them after re-checking the best 100.",
  /** How long the graph takes to build, beside Clusters. */
  graphBuild: "In our test with 20,000 vectors it took five times as long as Clusters.",
  /** The graph beside the exact scan, on the stress test's smallest size. */
  graphBesideScan: "In our test with 20,000 vectors it took about 10 milliseconds a question. The graph took 1, with 1,058 comparisons instead of 20,000.",
  /** What Trees finds, what that takes, and what the planes of its trees weigh. One run. */
  treesFound: "In our test with 1,000 passages, 10 trees and 620 candidates found over 99% of the true nearest.",
  treesCompared: "In our test with 1,000 passages it took 775 comparisons, 151 of them with planes.",
  treesKept: "In our test with 1,000 passages, the planes of 10 trees took almost half as much memory as the vectors.",
  /** The same for Two-part clusters. */
  twoPartFound: "In our test with 1,000 passages, searching 64 cells found 97% of the true nearest.",
  twoPartCompared: "In our test with 1,000 passages, 64 centres made 1,024 cells, and a search took 393 comparisons.",
  /** Clusters via a graph, beside Clusters. */
  centersByGraphFound: "In our test with 1,000 passages, searching 17 of 126 cells found 95% of the true nearest.",
  centersByGraphCompared: "In our test with 1,000 passages it took fewer than 300 comparisons, and Clusters 386.",
  centersByGraphBuild: "In our test with 20,000 vectors it took eight times as long as Clusters.",
  /** Rounded to 8 bits: by the rounded numbers alone, and with the best re-checked. */
  roundedFound: "In our test with 1,000 passages it found 99% of the true nearest, and all of them after re-checking the best 100.",
  roundedTime: "In our test with 20,000 vectors it took about as long as an exact scan.",
  /** What turning the vectors brings the codes, and what it costs, beside Compressed. */
  rotatedFound: "In our test with 1,000 passages its codes found 83% of the true nearest, and those of Compressed 71%.",
  rotatedLoss: "In our test with 1,000 passages the codes then lost about a third as much.",
  rotatedBuild: "In our test with 1,000 passages it took 14 times as long as Compressed.",
  /** Signatures alone, and with the best re-checked. The time is with re-checking. */
  signaturesFound: "In our test with 1,000 passages, 512 bits found 63% of the true nearest, and all of them after re-checking the best 100.",
  signaturesTime: "In our test with 20,000 vectors it took 1.5 milliseconds, and an exact scan about 10.",
  /** A graph whose search reads codes: by them alone, and with the best re-checked. */
  graphOfCodesFound: "In our test with 1,000 passages they found 71% of the true nearest, as in Compressed, and all of them after re-checking the best 100.",
  /** What the turn brings where codes are kept in cells, and what it costs, beside Clusters + compressed. */
  rotatedInCellsFound: "In our test with 1,000 passages they found 81% of the true nearest, and codes without the rotation 70%.",
  rotatedInCellsBuild: "In our test with 1,000 passages they took nine times as long as Clusters + compressed.",

  // ---- With the settings the sentence names, or with none. ---- //
  /** An exact scan of what one person has. */
  scanOfFew: "in our test, 1,000 passages took half a millisecond.",
  /** An exact scan of the stress test's smallest size. */
  scanOfMany: "In our test a scan of 20,000 vectors took about 10 milliseconds.",
  /** Clusters with one cell searched and with eight, for the experiment that goes from one to all. */
  cellByCell: "In our test with 1,000 passages in 32 cells, 1 cell found 45% of the true nearest. 8 cells found 95%, with 348 comparisons instead of 1,000.",
  /** How the work of the graph grows. FAISS. */
  graphCompared: "In our test with FAISS, finding over 99% of the true nearest took 991 for 20,000 vectors and 3,106 for a million.",
  /** Where an index begins to pay. FAISS. */
  aMillion: "In our test on a server, with made-up vectors, that took 130 milliseconds a question. A graph compared the question with 1,616 of them, took less than 1 millisecond, and found 95.5% of the true nearest.",
} as const;

/**
 * What the turn of "Rotated + compressed" does, drawn from the same 1,000 passages: how much the vectors differ in each
 * number of four of the 48 parts, in thousandths of all their differences.
 */
export const MEASURED_TURN = {
  asTheyCome: [
    [1.7, 2.2, 2.9, 2.5, 2.1, 3.0, 2.8, 2.7],
    [2.1, 2.0, 3.4, 3.0, 2.6, 3.0, 2.0, 2.8],
    [3.1, 3.5, 2.9, 2.2, 2.8, 2.5, 2.6, 2.4],
    [2.3, 3.9, 1.1, 2.6, 2.9, 1.6, 2.2, 3.0],
  ],
  turned: [
    [23.9, 2.4, 1.3, 0.7, 0.4, 0.3, 0.2, 0.2],
    [11.0, 2.8, 1.5, 0.8, 0.5, 0.2, 0.2, 0.1],
    [7.0, 3.4, 1.8, 1.2, 0.4, 0.3, 0.2, 0.2],
    [5.3, 4.2, 2.1, 0.8, 0.6, 0.2, 0.2, 0.2],
  ],
} as const;
