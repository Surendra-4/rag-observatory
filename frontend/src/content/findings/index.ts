import { newestFirst } from "@/lib/findings/posts";
import type { Post } from "@/lib/findings/types";
import { post as chunkSize } from "./chunk-size";
import { post as howManyPassages } from "./how-many-passages";
import { post as howSmall } from "./how-small";
import { post as rankFusion } from "./rank-fusion";
import { post as secondReading } from "./second-reading";
import { post as whichIndex } from "./which-index";

/**
 * Every post under "Findings". To add one, import it and name it in the list:
 *
 *     import { post as chunkSize } from "./chunk-size";
 *
 * The pages show them by their day, the newest first. Of two from the same day, the one further up here comes first.
 */
export const POSTS: readonly Post[] = newestFirst([chunkSize, rankFusion, secondReading, howManyPassages, whichIndex, howSmall]);
