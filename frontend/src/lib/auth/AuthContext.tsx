"use client";

import * as React from "react";
import { ApiError, accountApi, authApi, type AuthUser, type CodeSent, type TokenResponse } from "@/lib/api";
import type { DeletionProof } from "@/lib/api/account";
import { apiFetch } from "@/lib/api/client";
import { forgetConversations } from "@/lib/ask/conversations";
import { asError } from "@/lib/utils/asError";
import { clearToken, getToken, onTokenChange, setToken, tokenAccount, tokenRanOut } from "./token";

/** How long to wait before asking the server again who is signed in, when it could not be reached. */
const RETRY_MS = 3000;

type Status = "loading" | "authenticated" | "anonymous";

/**
 * Whether the account went although no answer to the request came through. The
 * session that asked was good a moment ago; once the account is gone the
 * server no longer knows it.
 */
async function goneAnyway(e: unknown): Promise<boolean> {
  if (!(e instanceof ApiError) || !e.unanswered) return false;
  try {
    await authApi.me();
    return false;
  } catch (asked) {
    return asked instanceof ApiError && asked.status === 401;
  }
}

/** Ends the session of `token` on the server. It is named, since this browser may have forgotten it by then. */
const endSession = (token: string) => apiFetch("/api/v1/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } });

interface AuthContextValue {
  status: Status;
  user: AuthUser | null;
  /** Why the server has not said yet who is signed in, while it is asked again and again. */
  noAnswer: Error | null;
  /** True once the deployment's provider config is known. */
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  /** Makes an account and signs in: null. Where addresses are confirmed there is no account yet, and this says what the code is for. */
  signup: (email: string, password: string, name?: string) => Promise<CodeSent | null>;
  /** Makes the account of a sign-up with the code sent to its address, and signs in. */
  confirmSignup: (signupId: string, code: string) => Promise<void>;
  /** Forgets this session here, at once, and ends it on the server. */
  logout: () => void;
  /** The session that was signed out here last is still open on the server: why, and a way to end it after all. */
  stillOpen: { why: Error; end: () => void } | null;
  /** Ends every session of the account, this one included. */
  signOutEverywhere: () => Promise<void>;
  /** Sets a new password. This device stays signed in; every other one is signed out. */
  changePassword: (current: string, next: string) => Promise<void>;
  /** Deletes the account for good, then forgets it here. */
  deleteAccount: (proof: DeletionProof) => Promise<void>;
  /** True from the moment this page deleted its account until someone signs in or the page is reloaded. */
  accountDeleted: boolean;
  /** And how many places on the server may still hold some of its text. */
  notCleaned: number;
  /** Adopt a token obtained out-of-band: the answer to a Google or GitHub sign-in that this tab began. */
  adoptToken: (token: string) => Promise<void>;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = React.useState<Status>("loading");
  const [user, setUser] = React.useState<AuthUser | null>(null);
  const [ready, setReady] = React.useState(false);
  const [accountDeleted, setAccountDeleted] = React.useState(false);
  const [notCleaned, setNotCleaned] = React.useState(0);
  const [noAnswer, setNoAnswer] = React.useState<Error | null>(null);
  const [left, setLeft] = React.useState<{ token: string; why: Error } | null>(null);
  const signedIn = React.useRef<AuthUser | null>(null);
  signedIn.current = user;
  const retry = React.useRef<number | undefined>(undefined);
  const deleting = React.useRef(false);

  const loadMe = React.useCallback(async () => {
    window.clearTimeout(retry.current);
    const asked = getToken();
    if (!asked) {
      setUser(null);
      setStatus("anonymous");
      return;
    }
    try {
      const res = await authApi.me();
      if (getToken() !== asked) return; // another tab changed who is signed in meanwhile: it asks again
      setNoAnswer(null);
      setUser(res.user);
      setStatus("authenticated");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // The server says no to that token; the API client has dropped it, if
        // it was still the one in use, and the listener below did the rest.
        setNoAnswer(null);
        if (getToken() && getToken() !== asked) void loadMe();
        return;
      }
      // The server could not be reached, or stumbled. That says nothing about
      // the session: keep it, keep what is on screen, and ask again shortly.
      setNoAnswer(asError(e));
      setStatus((s) => (s === "authenticated" ? s : "loading"));
      retry.current = window.setTimeout(() => void loadMe(), RETRY_MS);
    }
  }, []);

  React.useEffect(() => {
    void loadMe().finally(() => setReady(true));
    const stop = onTokenChange((token, fromAnotherTab, before) => {
      if (!token) {
        // Signed out here or in another tab, or refused by the server. What the
        // account kept in this browser goes with a session that was ended on
        // purpose (sign-out, sign out everywhere, a changed password). One that
        // merely ran out keeps it for when its owner signs in again.
        const account = tokenAccount(before) ?? signedIn.current?.id;
        if (account && before && !tokenRanOut(before)) forgetConversations(account);
        window.clearTimeout(retry.current);
        if (deleting.current) return; // deleteAccount shows what became of it, once it knows
        setUser(null);
        setStatus("anonymous");
        return;
      }
      if (!fromAnotherTab) return;
      // Another tab signed in. Unless it is plainly the same account (a changed
      // password), take this screen down before anything on it can carry on
      // under the new token: a file being added must not land in the other
      // account's library.
      const same = tokenAccount(token) !== null && tokenAccount(token) === (tokenAccount(before) ?? signedIn.current?.id);
      if (!same) {
        setUser(null);
        setStatus("loading");
      }
      void loadMe();
    });
    return () => {
      stop();
      window.clearTimeout(retry.current);
    };
  }, [loadMe]);

  const enter = React.useCallback((res: TokenResponse) => {
    setToken(res.access_token);
    setUser(res.user);
    setStatus("authenticated");
  }, []);

  const login = React.useCallback(async (email: string, password: string) => {
    enter(await authApi.login({ email, password }));
  }, [enter]);

  const signup = React.useCallback(async (email: string, password: string, name?: string) => {
    const res = await authApi.signup({ email, password, name });
    if ("signup_id" in res) return res;
    enter(res);
    return null;
  }, [enter]);

  const confirmSignup = React.useCallback(async (signupId: string, code: string) => {
    enter(await authApi.confirmSignup({ signup_id: signupId, code }));
  }, [enter]);

  const adoptToken = React.useCallback(async (token: string) => {
    setToken(token);
    await loadMe();
  }, [loadMe]);

  const forget = React.useCallback(() => {
    clearToken();
    setUser(null);
    setStatus("anonymous");
  }, []);

  /** A sign-out that the server has not heard of must be known: until then the session can still be used. */
  const end = React.useCallback(async (token: string) => {
    setLeft(null);
    try {
      await endSession(token);
    } catch (e) {
      setLeft({ token, why: asError(e) });
    }
  }, []);

  const logout = React.useCallback(() => {
    const token = getToken();
    if (token) void end(token);
    // The account keeps its conversations; this browser's copy of them goes.
    if (user) forgetConversations(user.id);
    forget();
  }, [end, forget, user]);

  const signOutEverywhere = React.useCallback(async () => {
    await accountApi.endAllSessions();
    if (user) forgetConversations(user.id);
    forget();
  }, [forget, user]);

  const changePassword = React.useCallback(async (current: string, next: string) => {
    const res = await accountApi.changePassword({ current_password: current, new_password: next });
    setToken(res.access_token);
    setUser(res.user);
  }, []);

  const deleteAccount = React.useCallback(async (proof: DeletionProof) => {
    // Once the account is gone the server refuses this page's other requests,
    // maybe before its answer to this one is in. That must not pass for a sign-out.
    const sent = getToken();
    deleting.current = true;
    try {
      const answer = await accountApi.deleteAccount(proof).catch(async (e: unknown) => {
        if (!(await goneAnyway(e))) throw e;
        return null;
      });
      if (user) forgetConversations(user.id);
      // Another tab may have signed someone else in meanwhile. Their session
      // stays, and it is not their account that was deleted.
      const now = getToken();
      if (!now || tokenAccount(now) === tokenAccount(sent)) {
        setAccountDeleted(true);
        setNotCleaned(answer?.not_cleaned ?? 0);
        clearToken();
      }
    } finally {
      deleting.current = false;
      if (!getToken()) forget();
    }
  }, [forget, user]);

  // While rendering: an effect can run late, after the next account was deleted too, and take that back.
  if (user && accountDeleted) setAccountDeleted(false);

  const value: AuthContextValue = {
    status, user, noAnswer, ready, login, signup, confirmSignup, logout, signOutEverywhere, changePassword, deleteAccount, accountDeleted,
    notCleaned, adoptToken, stillOpen: left && { why: left.why, end: () => void end(left.token) },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within <AuthProvider>");
  return ctx;
}
