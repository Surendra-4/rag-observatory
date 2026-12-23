import { apiFetch } from "./client";
import type { ConversationSyncRequest, ConversationSyncResponse } from "./types";

/** Hand in what this browser has that the account does not, and get what it is missing. */
export function syncConversations(body: ConversationSyncRequest): Promise<ConversationSyncResponse> {
  return apiFetch("/api/v1/conversations/sync", { method: "POST", body });
}

/** Deletes one for good, on every device. */
export function deleteConversation(id: string): Promise<{ deleted: boolean }> {
  return apiFetch(`/api/v1/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function deleteAllConversations(): Promise<{ deleted: boolean }> {
  return apiFetch("/api/v1/conversations", { method: "DELETE" });
}
