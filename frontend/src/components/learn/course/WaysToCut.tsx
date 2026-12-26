import { FOUR_CUTS } from "@/lib/learn/cutting";

/** One text cut in four ways. A line in the one colour is a cut. */
export function WaysToCut() {
  return (
    <ul className="grid max-w-3xl gap-x-10 gap-y-8 sm:grid-cols-2">
      {FOUR_CUTS.map(({ name, passages }) => (
        <li key={name} className="min-w-0">
          <p className="mb-2 font-semibold">{name}</p>
          <ol className="divide-y divide-accent border-y border-border text-[0.9375rem] leading-normal">
            {passages.map((passage) => <li key={passage} className="whitespace-pre-line break-words py-2.5">{passage}</li>)}
          </ol>
        </li>
      ))}
    </ul>
  );
}
