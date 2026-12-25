"use client";

import * as React from "react";
import { Field } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import type { Settings } from "@/lib/lab/parts";
import type { RoomIndex } from "../room";
import { SettingsButton, SettingSlider } from "../SettingSlider";
import { searchSpecs } from "./results";

/** Two sliders side by side only where the longest label, its usual name and its value fit into one line. The last has a row of its own where there is none to stand beside it. */
const SLIDERS = "mt-5 grid items-start gap-x-10 gap-y-5 [@container(min-width:48rem)]:grid-cols-2 [@container(min-width:48rem)]:[&>:last-child:nth-child(odd)]:col-span-2";

/**
 * One of the built indexes, and what it can be told from one search to the next without being built again. `children` are
 * sliders that join the others. `folded`: they are behind a closed “Settings”.
 */
export function SearchSettings({ indexes, index, onIndex, settings, onSettings, folded = false, children }: {
  indexes: readonly RoomIndex[];
  index: RoomIndex;
  onIndex: (id: string) => void;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  folded?: boolean;
  children?: React.ReactNode;
}) {
  const id = React.useId();
  const [open, setOpen] = React.useState(!folded);
  return (
    <div>
      <Field label="Index" htmlFor={id} aside={folded && <SettingsButton of={index.name} open={open} controls={`${id}-settings`} onToggle={() => setOpen(!open)} />}>
        <Select id={id} value={index.id} options={indexes.map((one) => ({ value: one.id, label: one.name }))} onChange={(event) => onIndex(event.target.value)} />
      </Field>
      <div id={`${id}-settings`} hidden={!open} className={open ? SLIDERS : undefined}>
        {open && (
          <>
            {children}
            {searchSpecs(index).map((spec) => (
              <SettingSlider
                key={spec.key} kind={index.kind} spec={spec} settings={{ ...index.params, ...settings }} suggested={index.settings[spec.key]} count={index.count} dim={index.dim}
                onChange={(value) => onSettings({ ...settings, [spec.key]: value })}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
