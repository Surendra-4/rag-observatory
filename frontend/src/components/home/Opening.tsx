import { WRAP } from "@/components/layout/wrap";
import { ObservatoryPlate } from "@/components/plates/ObservatoryPlate";
import { cn } from "@/lib/utils/cn";
import { StartWithExample, UseOwnFiles } from "./WayIn";

/** The title page: what one learns here, the way to begin, and the observatory it is named after. The words stand over the engraving's open sky. */
export function Opening() {
  return (
    <section aria-labelledby="title" className="relative mx-auto max-w-[90rem]">
      <div className={cn(WRAP, "min-[901px]:absolute min-[901px]:inset-x-0 min-[901px]:top-0")}>
        <div className="pt-8 min-[901px]:w-[52%] min-[901px]:max-w-[41.25rem] min-[901px]:pt-9 xl:pt-[2.875rem]">
          <h1 id="title" className="font-display text-[clamp(2.5rem,11.6vw,4.5rem)] leading-none tracking-[-0.022em] min-[901px]:whitespace-nowrap min-[901px]:text-[clamp(3rem,6vw,5.375rem)] min-[1241px]:text-[5.375rem]">
            Learn how AI <br className="max-[339px]:hidden" />finds its answers.
          </h1>
          <p className="mt-5 max-w-[33em] text-[1.0625rem] leading-[1.58] text-fg-muted xl:mt-[1.625rem] xl:text-[1.1875rem]">
            <strong className="font-medium text-fg">Retrieval-augmented generation (RAG)</strong>, taught by doing: ask your own files a question, open every step, then build the search yourself.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-[1.875rem] gap-y-2 min-[901px]:mt-5 xl:mt-8">
            <StartWithExample />
            <UseOwnFiles />
          </div>
        </div>
      </div>
      {/* Its walls run from edge to edge of the page's column, so it is as much wider as its sky is. On a phone it shows its dome. */}
      <div className="flex justify-center overflow-hidden max-[900px]:mt-1.5">
        <ObservatoryPlate className="w-full shrink-0 min-[600px]:w-[min(90rem,calc((100%-3rem)*1.16129))] min-[600px]:max-[900px]:[&>svg]:!ms-0 min-[600px]:max-[900px]:[&>svg]:!w-full" />
      </div>
    </section>
  );
}
