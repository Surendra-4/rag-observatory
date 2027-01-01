import type { AuthUser } from "@/lib/api";

/**
 * Whether people sign in to this server, so that every file belongs to one account, as a signed-in account shows it. Where
 * nobody signs in everyone is the admin, and every account can be deleted. Where people do, only the admin is the admin,
 * and theirs cannot (`may_be_deleted` in src/api/dependencies.py).
 */
export const peopleSignIn = (user: AuthUser | null | undefined): boolean => !!user && (!user.is_admin || user.can_delete === false);
