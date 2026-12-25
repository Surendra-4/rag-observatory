"use client";

import { MoonIcon, SunIcon, SystemIcon } from "@/components/ui/icons";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useTheme } from "@/lib/hooks/useTheme";

const THEMES = [
  { value: "light", icon: <SunIcon />, label: "Light" },
  { value: "dark", icon: <MoonIcon />, label: "Dark" },
  { value: "system", icon: <SystemIcon />, label: "Match my device" },
] as const;

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return <SegmentedControl label="Theme" options={THEMES} value={theme} onChange={setTheme} />;
}
