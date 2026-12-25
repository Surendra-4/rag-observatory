"use client";

import { usePathname } from "next/navigation";
import { APP_HOME } from "@/lib/utils/paths";
import { HeaderBar } from "./HeaderBar";

/** The top of every signed-in page. Ask has a box of its own for a question. */
export function Header() {
  return <HeaderBar question={usePathname() !== APP_HOME} />;
}
