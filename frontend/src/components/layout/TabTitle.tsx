/**
 * Names the browser's tab from inside a page, for a name that only the browser
 * knows, such as a file's. The route must then leave its own title empty
 * (`metadata = { title: { absolute: "" } }`): Next puts that one in place after
 * the page, so it would win.
 */
export function TabTitle({ name }: { name: string }) {
  return <title>{`${name} · The RAG Observatory`}</title>;
}
