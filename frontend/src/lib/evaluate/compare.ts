/** Two runs beside each other, in words. Which of the two did better on a question is counted, but no value is called good or bad. */

import type { ComparedMetric, RunEntry } from "@/lib/api/evaluate";
import { difference, type Unit } from "./values";

/** Under so many questions only large differences show: FEW in src/evaluation/compare.py. */
export const FEW = 30;
export const FEW_QUESTIONS = "This finds large differences only.";

/** Why two runs cannot be compared, as far as that is known before the server is asked. Null: it can be tried. */
export function whyNot(a: RunEntry, b: RunEntry): string | null {
  if (a.id === b.id) return "Choose two different runs.";
  if (a.test_set !== b.test_set) return `These two asked different questions: “${a.test_set_name}” and “${b.test_set_name}”. Only runs on the same test set can be compared.`;
  const [left] = [a, b].filter(({ state }) => state !== "done");
  return left ? "One of the two is not finished. Go on with it first." : null;
}

/** Whether the interval leaves out 0. Null: there is no interval, because too few questions have a value in both. */
export const isClear = ({ low, high }: Pick<ComparedMetric, "low" | "high">): boolean | null => (low === null || high === null ? null : low > 0 || high < 0);

export function inWords(metric: ComparedMetric, unit: Unit): string {
  if (metric.difference === null) return "Nothing to compare";
  const clear = isClear(metric);
  if (clear === null) return "Too few questions to say";
  if (!clear) return "No clear difference";
  return metric.difference > 0 ? `B is higher by ${difference(unit, metric.difference).slice(1)}` : `B is lower by ${difference(unit, metric.difference).slice(1)}`;
}

/** The warning of the server, and the one on few questions where it is due and not said. */
export function warningOf(warning: string | null, questions: number): string | null {
  if (questions >= FEW || warning?.includes(FEW_QUESTIONS)) return warning;
  return [FEW_QUESTIONS, warning].filter(Boolean).join(" ");
}
