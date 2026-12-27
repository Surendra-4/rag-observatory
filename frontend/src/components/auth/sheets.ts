/** What each way in says at its top. Also before its form is there (`SheetOpening`), so it is no part of a script. */
export const SHEETS = {
  login: { title: "Welcome back", line: "Sign in to work with your own files." },
  signup: { title: "Create your account", line: "Files you add are private: only you can search them." },
  reset: { title: "Reset your password", line: "Enter your email and we’ll send you a link to set a new one." },
} as const;
