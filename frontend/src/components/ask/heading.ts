/** Each view of the Ask page has one heading with this id. */
export const HEADING_ID = "ask-heading";

/** The box where a question is typed. There is one, whatever the room shows. */
export const QUESTION_ID = "start-question";

/** After a press that replaced what was on screen, carry on from the page's heading instead of from nowhere. */
export function focusHeading(): void {
  document.getElementById(HEADING_ID)?.focus({ preventScroll: true });
}
