import { DataTable, type Column as Heading } from "@/components/ui/DataTable";
import type { Column, Table } from "@/lib/findings/types";
import { headed, printerFor, withCommas } from "@/lib/findings/units";
import { cn } from "@/lib/utils/cn";
import { tableWidth } from "./sizes";

const isText = ({ unit }: Column): boolean => unit === "text";

/** Two measures over and over, such as a share and the characters that it took. */
const inPairs = (columns: readonly Column[]): boolean =>
  columns.length >= 4 && columns.length % 2 === 0 && !columns.some(isText) && columns[0].unit !== columns[1].unit && columns.every(({ unit }, i) => unit === columns[i % 2].unit);

/**
 * A table of the results. In a column of numbers all have the same decimals, and a word can stand where nothing was
 * measured. Measures that come in pairs share a column, the second under the first. On a phone the words that say more
 * of a name stand under it, so that the numbers are in sight.
 */
export function ResultTable({ table: { title, columns, rows } }: { table: Table }) {
  const [first, ...rest] = columns;
  const paired = inPairs(rest);
  const main = paired ? rest.filter((_, i) => i % 2 === 0) : rest;
  const more = isText(first) ? rest.filter(isText) : [];
  const printers = new Map(columns.map(({ key, unit }) => [key, unit === "text" ? String : printerFor(unit, rows.map((row) => row[key]).filter((cell) => typeof cell === "number"))]));

  const say = (row: number, { key }: Column): string => {
    const cell = rows[row][key];
    if (cell === undefined) throw new Error(`The table “${title}” has no “${key}” in row ${row + 1}.`);
    return typeof cell === "number" ? printers.get(key)!(cell) : withCommas(cell);
  };
  const styleOf = (row: number, column: Column): string => {
    // A long text would be squeezed to its longest word.
    if (isText(column)) return cn(column === first && "font-medium", rows.some(({ [column.key]: cell }) => String(cell).length > 16) ? "sm:min-w-[12.5rem]" : "sm:whitespace-nowrap", more.includes(column) && "max-sm:hidden");
    return cn("text-end", typeof rows[row][column.key] === "number" ? "whitespace-nowrap" : "text-fg-muted sm:whitespace-nowrap");
  };
  const heading = (column: Column, under?: Heading["under"]): Heading => ({ label: headed(column.label, column.unit), right: !isText(column), under, wideOnly: more.includes(column) });
  return (
    <div style={{ maxWidth: tableWidth(main.length + 1) }}>
      <DataTable
        caption={title} compact pinFirst={main.length > 1}
        head={[
          heading(first, more.length > 0 && <span className="sm:hidden">{more.map(({ label }) => label).join(", ")}</span>),
          ...main.map((column, c) => heading(column, paired && headed(rest[2 * c + 1].label, rest[2 * c + 1].unit))),
        ]}
      >
        {rows.map((_, i) => (
          <tr key={i}>
            <td className={styleOf(i, first)}>
              {say(i, first)}
              {more.map((column) => <span key={column.key} className="block font-normal text-fg-muted sm:hidden">{say(i, column)}</span>)}
            </td>
            {main.map((column, c) => (
              <td key={column.key} className={styleOf(i, column)}>
                {say(i, column)}
                {paired && <span className="block text-sm text-fg-muted">{say(i, rest[2 * c + 1])}</span>}
              </td>
            ))}
          </tr>
        ))}
      </DataTable>
    </div>
  );
}
