"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

/**
 * Lets Back lead to the places that plain links open, such as “Skip to the page”. The browser makes their entries in its
 * history by itself, and the router ignores an entry that is not its own: Back would change the address and leave up
 * whatever page was there. Told of the address once more, the router makes the entry its own.
 */
export function usePlaceLinks(pathname: string): void {
  const router = useRouter();
  React.useEffect(() => {
    const entered = () => {
      if (window.history.state !== null) return;
      const { pathname: path, search, hash } = window.location;
      if (path === pathname) window.history.replaceState(null, "", path + search + hash);
      // Pressed before this ran for the first time, so the router was never told, and shows another page now.
      else router.replace(path + search + hash);
    };
    window.addEventListener("popstate", entered);
    return () => window.removeEventListener("popstate", entered);
  }, [pathname, router]);
}
