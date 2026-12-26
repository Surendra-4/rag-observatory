/**
 * What the chapter on running a system says of this site's own server, by its code: `tests/unit/courseMeasured.test.ts` holds
 * each against it. The limits are those the hosted site starts with (`src/api/hosted.py`) and the defaults of `src/config.py`.
 */
export const HOSTED = {
  passages_in_all: 3000, passages_each: 1000,
  questions_a_minute: 20, questions_a_day: 300,
  rounded_ms: 50, conversations: 30,
  pipelines_each: 5, passages_of_pipelines: 1000,
} as const;
