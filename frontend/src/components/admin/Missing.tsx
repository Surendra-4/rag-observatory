import type * as React from "react";
import NotFound from "@/app/not-found";
import { TabTitle } from "@/components/layout/TabTitle";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";

/** What an address without a page shows, the name of the tab included. */
export function Missing() {
  return (
    <>
      <TabTitle name="Page not found" />
      <NotFound />
    </>
  );
}

/** What the admin is told where the page does not open for them. Never shown to anyone else: they get `Missing`. */
function Closed({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <TabTitle name="Admin" />
      <PageHeader title="Admin" description="Who has an account here, and how the site is used." />
      <Note tone="warning" title={title}>{children}</Note>
    </>
  );
}

/** The admin's own address is not confirmed. The server refuses then, so it is not asked. */
export function ConfirmFirst() {
  return (
    <Closed title="Confirm your email address first">
      This page shows names and email addresses, so it opens only for an admin whose own address is confirmed. Signing in with Google
      or GitHub confirms it. So does a new password, set with the link that is mailed for one.
    </Closed>
  );
}

/** The server has no such page: it asks nobody to sign in. */
export function NotOnThisServer() {
  return (
    <Closed title="No admin page on this server">
      This server does not ask people to sign in. The admin page is there only where it does.
    </Closed>
  );
}
