/**
 * What a mark is made of, in the colour of the text around it: its outline, and what is filled of it. It goes in an `svg` or a
 * `g` of its own, in which 16 by 16 around 0,0 are as large as the mark is to be.
 */
export const MarkPaths = ({ shape, ink }: { shape: string; ink: string | null }) => (
  <>
    {ink && <path d={ink} fill="currentColor" stroke="none" />}
    <path d={shape} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
  </>
);
