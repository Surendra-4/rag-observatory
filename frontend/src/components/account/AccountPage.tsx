"use client";

import * as React from "react";
import { PageHeader, Panel } from "@/components/ui/Page";
import { Facts } from "@/components/ui/Section";
import type { AuthUser } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { ChangePassword } from "./ChangePassword";
import { DeleteAccount } from "./DeleteAccount";
import { SignOutEverywhere } from "./SignOutEverywhere";

const PROVIDERS: Record<string, string> = { google: "Google", github: "GitHub" };

/** How the account signs in, in words. An account linked to Google or GitHub may keep its password too. */
export function signInMethod(user: AuthUser): string {
  const provider = PROVIDERS[user.provider];
  if (!provider) return "Email and password";
  return user.has_password ? `${provider}, or email and password` : provider;
}

export function AccountPage() {
  const { user } = useAuth();
  if (!user) return null; // only signed-in pages get this far
  return (
    <>
      <PageHeader title="Account" description="How you sign in, and where you are signed in." />
      <div className="max-w-[44rem] space-y-6">
        <Panel id="details" title="Your details">
          <Facts rows={[
            ["Name", user.name ? <bdi dir="auto">{user.name}</bdi> : "Not set"],
            ["Email", user.email],
            ["Signs in with", signInMethod(user)],
          ]} />
        </Panel>
        {user.has_password && <ChangePassword />}
        <SignOutEverywhere />
        <DeleteAccount />
      </div>
    </>
  );
}
