"use client";

import { MoonIcon, SunIcon, SystemIcon } from "@/components/ui/icons";
import { useTheme } from "@/lib/hooks/useTheme";
import { cn } from "@/lib/utils/cn";

const THEMES = [
  { id: "light", Icon: SunIcon, label: "Light" },
  { id: "dark", Icon: MoonIcon, label: "Dark" },
  { id: "system", Icon: SystemIcon, label: "Match my device" },
] as const;

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className={cn("inline-flex gap-1 rounded-full bg-sunken p-1", className)}>
      {THEMES.map(({ id, Icon, label }) => (
        <button
          key={id} type="button" role="radio" aria-checked={theme === id} aria-label={label} title={label} onClick={() => setTheme(id)}
          className={cn("grid h-8 w-10 place-items-center rounded-full", theme === id ? "bg-surface shadow-card" : "text-fg-muted hover:text-fg")}
        >
          <Icon />
        </button>
      ))}
    </div>
  );
}
