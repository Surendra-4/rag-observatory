/** Loads the page that is open afresh, from the server. In a file of its own so that a test can stand in for it: a test's browser goes nowhere. */
export function loadAfresh(): void {
  window.location.reload();
}
