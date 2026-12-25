/** A term explained, or a caveat: in the margin of the text where there is one. */
export function SideNote({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <aside aria-label={title} className="border-t border-accent pt-3 max-lg:border-b max-lg:pb-4 text-[0.9375rem] leading-[1.6]">
      <p className="font-display text-[1.0625rem] italic leading-snug">{title}</p>
      <p className="mt-1.5 text-fg-muted">{children}</p>
    </aside>
  );
}
