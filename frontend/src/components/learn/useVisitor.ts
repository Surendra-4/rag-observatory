import { useAuth } from "@/lib/auth/AuthContext";

/**
 * Whether the reader is someone without an account, or not signed in to it. They read the same page, with the numbers
 * of a new server in place of their own, and links that do not lead into rooms they cannot open yet. Until it is known who
 * reads, as in the page the server sends, it is taken to be a visitor: so the text waits for nothing.
 */
export const useVisitor = (): boolean => useAuth().status !== "authenticated";
