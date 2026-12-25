/** What is pointed at, in words, under the drawing. It has the room of the longest of `all`, so that nothing below it moves. */
export function Sentence({ children, all }: { children: string; all: readonly string[] }) {
  const longest = all.reduce((a, b) => (b.length > a.length ? b : a), children);
  return (
    <p data-longest={longest} className="mt-3 grid max-w-[50ch] text-fg-muted [overflow-wrap:anywhere] after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-longest)]">
      <span className="col-start-1 row-start-1">{children}</span>
    </p>
  );
}
