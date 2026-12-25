import { useAuth } from "@/lib/auth/AuthContext";

/**
 * Whether the reader is someone without an account, or not signed in to it. They read the same page, with the numbers
 * of a new server in place of their own, and links that do not lead into rooms they cannot open yet.
 */
export const useVisitor = (): boolean => useAuth().status === "anonymous";
