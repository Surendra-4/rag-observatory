"use client";

import { Fact, LINES } from "@/components/settings/Lines";
import { useNewsletterOffered } from "@/components/newsletter/useOffered";
import { PanelLinks, SettingsFrame } from "@/components/settings/SettingsFrame";
import { PageHeader, Panel } from "@/components/ui/Page";
import type { AuthUser } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { ChangePassword } from "./ChangePassword";
import { CountingUse } from "./CountingUse";
import { DeleteAccount } from "./DeleteAccount";
import { FindingsByMail } from "./FindingsByMail";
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
  const mails = useNewsletterOffered(!!user) === true;
  if (!user) return null; // only signed-in pages get this far
  const parts = [
    { id: "details", title: "Your details" },
    ...(user.has_password ? [{ id: "password", title: "Change password" }] : []),
    { id: "sessions", title: "Sign out everywhere" },
    { id: "usage", title: "Counting how you use the site" },
    ...(mails ? [{ id: "new-findings", title: "New findings by mail" }] : []),
    { id: "delete-account", title: "Delete your account" },
  ];
  return (
    <>
      <PageHeader title="Account" description="Who you are here, how you sign in, and what is counted." />
      <SettingsFrame menu={<PanelLinks parts={parts} />}>
        <div className="space-y-6">
          <Panel id="details" title="Your details">
            <dl className={LINES}>
              <Fact name="Name" value={user.name ? <bdi dir="auto">{user.name}</bdi> : "Not set"} />
              <Fact name="Email" value={user.email} />
              <Fact name="Signs in with" value={signInMethod(user)} />
            </dl>
          </Panel>
          {user.has_password && <ChangePassword />}
          <SignOutEverywhere />
          <CountingUse />
          {mails && <FindingsByMail />}
          <DeleteAccount />
        </div>
      </SettingsFrame>
    </>
  );
}
