import { apiFetch } from "./client";
import type { AdminAccounts, AdminOverview, AdminSort } from "./types";

/** The two answers of the server for the admin's page. It gives them to the admin only, and asks for nothing to be kept. */

export function getOverview(days: 7 | 30 | 90, signal?: AbortSignal): Promise<AdminOverview> {
  return apiFetch(`/api/v1/admin/overview?days=${days}`, { signal });
}

export interface AccountsQuery {
  offset: number;
  limit: number;
  sort: AdminSort;
  order: "asc" | "desc";
  /** A part of a name or an address. */
  q: string;
}

/**
 * The header that carries what is looked for. Not the address: a host notes the addresses that are asked in a log of its own,
 * and a part of somebody's name or address is not to be in it. The server refuses it in the address.
 */
export const FIND_HEADER = "X-Find";

export function getAccounts({ offset, limit, sort, order, q }: AccountsQuery, signal?: AbortSignal): Promise<AdminAccounts> {
  const asked = new URLSearchParams({ offset: String(offset), limit: String(limit), sort, order });
  return apiFetch(`/api/v1/admin/accounts?${asked}`, { signal, headers: q ? { [FIND_HEADER]: encodeURIComponent(q) } : undefined });
}
