import * as React from "react";
import Link from "next/link";
import { MEASURED_HERE } from "@/lib/learn/findings";
import { Part } from "./Part";

/** The way from a lesson to the posts under Findings that put it to the test, where there are any. */
export function MeasuredHere({ id }: { id: keyof typeof MEASURED_HERE }) {
  const links = MEASURED_HERE[id];
  return links && (
    <Part title="Measured here" runIn>
      <p>{links.map(({ href, label }, i) => <React.Fragment key={href}>{i > 0 && " "}<Link href={href} className="link">{label}</Link></React.Fragment>)}</p>
    </Part>
  );
}
