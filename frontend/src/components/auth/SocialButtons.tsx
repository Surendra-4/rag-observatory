"use client";

import type * as React from "react";
import { buttonClass } from "@/components/ui/Button";
import { authApi } from "@/lib/api";
import { beginOAuth } from "@/lib/auth/oauthTab";
import { GithubIcon, GoogleIcon } from "./brandIcons";

const PROVIDERS = [
  { id: "google", label: "Continue with Google", Icon: GoogleIcon },
  { id: "github", label: "Continue with GitHub", Icon: GithubIcon },
] as const;

/**
 * Sign-in with another account. Only what this server has set up is shown. These
 * leave the page on purpose: the state cookie and the redirect need a real visit.
 * `next` is where they were going, for when they come back signed in. `children` stand under the buttons, where there are any.
 */
export function SocialButtons({ next = null, children, ...enabled }: { google: boolean; github: boolean; next?: string | null; children?: React.ReactNode }) {
  const shown = PROVIDERS.filter((p) => enabled[p.id]);
  if (!shown.length) return null;
  return (
    <div className="grid gap-3">
      {shown.map(({ id, label, Icon }) => (
        <button key={id} type="button" onClick={() => { window.location.href = authApi.oauthStartUrl(id, beginOAuth(next)); }} className={buttonClass({ variant: "secondary" }, "w-full")}>
          <Icon />
          {label}
        </button>
      ))}
      {children}
      <p className="mt-2 flex items-center gap-3 text-sm text-fg-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or with email</p>
    </div>
  );
}
