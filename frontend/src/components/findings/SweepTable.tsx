import { DataTable } from "@/components/ui/DataTable";
import type { Sweep } from "@/lib/findings/types";
import { headed, printerFor } from "@/lib/findings/units";
import { tableWidth } from "./sizes";
import { triedIn, wereTried } from "./sweep";

/** It holds what is only read out, which would else lie outside the frame of the table and widen the page. */
const NUMBER = "relative whitespace-nowrap text-end";

/** The numbers of a sweep: a row for each value that was tried and a column for each line, or a row for each point where the lines share no values. */
export function SweepTable({ sweep }: { sweep: Sweep }) {
  const tried = wereTried(sweep);
  return <div style={{ maxWidth: tableWidth(tried ? sweep.series.length + 1 : 3) }}>{tried ? <ByValue sweep={sweep} /> : <ByPoint sweep={sweep} />}</div>;
}

const printers = ({ x, y, series }: Sweep, values: readonly number[]) =>
  [printerFor(x.unit, values), printerFor(y.unit, series.flatMap(({ points }) => points.map((point) => point.y)))] as const;

function ByValue({ sweep }: { sweep: Sweep }) {
  const { title, x, series, usual } = sweep;
  const values = triedIn(sweep);
  const [across, up] = printers(sweep, values);
  return (
    <DataTable caption={title} compact pinFirst head={[{ label: headed(x.label, x.unit), right: true }, ...series.map(({ name }) => ({ label: name, right: true }))]}>
      {values.map((value) => (
        <tr key={value}>
          <td className={NUMBER}>{value === usual && <span className="me-3 text-sm text-fg-muted max-sm:me-0 max-sm:block">by default</span>}{across(value)}</td>
          {series.map(({ name, points }) => {
            const point = points.find((one) => one.x === value);
            return <td key={name} className={NUMBER}>{point ? up(point.y) : <span className="text-fg-muted"><span aria-hidden="true">–</span><span className="sr-only">not tried</span></span>}</td>;
          })}
        </tr>
      ))}
    </DataTable>
  );
}

function ByPoint({ sweep }: { sweep: Sweep }) {
  const { title, x, y, series } = sweep;
  const [across, up] = printers(sweep, triedIn(sweep));
  return (
    <DataTable caption={title} compact head={["Line", { label: headed(x.label, x.unit), right: true }, { label: headed(y.label, y.unit), right: true }]}>
      {series.flatMap(({ name, points }) => points.map((point, i) => (
        <tr key={`${name} ${i}`}><td className="font-medium">{name}</td><td className={NUMBER}>{across(point.x)}</td><td className={NUMBER}>{up(point.y)}</td></tr>
      )))}
    </DataTable>
  );
}
