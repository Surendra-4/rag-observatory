import { IndexTag } from "@/components/charts/IndexTag";
import { TermPill } from "@/components/ui/Term";
import { cn } from "@/lib/utils/cn";
import { kindOf, recipeName, type ServerRecipe } from "./serverRecipes";

/**
 * A recipe of the server, or with `name` an index made from it. It has the mark of its kind where the lab has that kind too.
 * `short` leaves out the small word beside the name, where the FAISS recipe stands under it and says the same.
 */
export function RecipeTag({ id, recipes, name, short, className }: { id: string; recipes: readonly ServerRecipe[]; name?: string; short?: boolean; className?: string }) {
  const kind = kindOf(id);
  if (kind) return <IndexTag kind={kind} name={name} term={short ? null : undefined} className={className} />;
  const recipe = recipeName(id, recipes);
  return (
    <span className={cn("min-w-0 break-words", className)}>
      <bdi className="font-semibold">{name ?? recipe}</bdi>
      {name && <span className="ms-2 inline-flex align-middle"><TermPill term={recipe} /></span>}
    </span>
  );
}
