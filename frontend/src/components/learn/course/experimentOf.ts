import type { Chapter } from "@/lib/learn/course";
import { LAB_GUIDE, type Experiment } from "@/lib/learn/guide";

/** The experiments of the lab guide that a chapter ends with, if it ends with any. */
export function experimentsOf({ tryIt, slug }: Pick<Chapter, "tryIt" | "slug">): Experiment[] {
  return "experiments" in tryIt ? tryIt.experiments.map((wanted) => {
    const experiment = LAB_GUIDE.find(({ id }) => id === wanted);
    if (!experiment) throw new Error(`The chapter “${slug}” names an experiment that the lab guide does not have: “${wanted}”.`);
    return experiment;
  }) : [];
}
