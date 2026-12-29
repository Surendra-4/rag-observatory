"use client";

import { Waiting } from "@/components/ui/Section";
import { useAuth } from "@/lib/auth/AuthContext";
import { AdminRoom } from "./AdminRoom";
import { ConfirmFirst, Missing } from "./Missing";

/**
 * The owner's page. The server checks who asks on every request; this only decides what stands on the screen. Anyone signed in
 * who is not the admin is shown what an address without a page shows, and the server is not asked for anything. Nor is it asked
 * for an admin whose address is not confirmed, whom it would refuse: they are told what to do.
 */
export function AdminPage() {
  const { user } = useAuth();
  // The frame shows this already until it is known who is signed in, and sends whoever is not to sign in first.
  if (!user) return <div className="py-16"><Waiting label="Opening your account" /></div>;
  if (!user.is_admin) return <Missing />;
  return user.email_verified ? <AdminRoom key={user.id} me={user.id} /> : <ConfirmFirst />;
}
