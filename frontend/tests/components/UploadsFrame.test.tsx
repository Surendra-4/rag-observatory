import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { documentsApi, ingestApi, statusApi, type IngestionResponse, type StatusResponse } from "@/lib/api";
import { SIGNED_OUT } from "@/lib/uploads/manager";
import { useUploads } from "@/lib/uploads/UploadsContext";

// The queue belongs to whoever is signed in, on every page of the site, and
// does not stop or vanish without a word.

const auth = vi.hoisted(() => ({ id: "ann", status: "authenticated", path: "/files", logout: () => {} }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    status: auth.status,
    ready: true,
    user: auth.status === "authenticated" ? { id: auth.id, email: "ann@example.com", name: "Ann", is_admin: false } : null,
    logout: auth.logout,
  }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => auth.path, useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const added = (names: string[]): IngestionResponse => ({ successes: names, failures: [], chunks: 3 * names.length, documents_ingested: names.length, request_id: "r" });

let uploadInParts: MockInstance<typeof ingestApi.uploadInParts>;
/** Settles the upload on its way. */
let finish: () => void;
/** The upload on its way was cut off. */
let cutOff: boolean;
let people = 0;

beforeEach(() => {
  auth.id = `ann-${++people}`; // a person's queue lasts as long as the tab, so each test is someone new
  auth.status = "authenticated";
  auth.path = "/files";
  cutOff = false;
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * 1024 * 1024 } as StatusResponse);
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  // On its way until told to finish, or until it is cut off, like a real request.
  uploadInParts = vi.spyOn(ingestApi, "uploadInParts").mockImplementation((f, options) => new Promise((resolve, reject) => {
    finish = () => resolve(added([f.name]));
    options?.signal?.addEventListener("abort", () => { cutOff = true; reject(new DOMException("Aborted", "AbortError")); });
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A page of the app with a button that queues a big file. */
function Files() {
  const uploads = useUploads();
  return <button type="button" onClick={() => uploads.add([{ kind: "parts", file: new File(["x"], "Lease.pdf") }], { reset: false, share: false })}>Queue Lease.pdf</button>;
}

const PUBLIC: Record<string, React.ReactNode> = { "/": <h1>Home</h1>, "/login": <h1>Sign in</h1> };
const page = () => <AppFrame>{PUBLIC[auth.path] ?? <Files />}</AppFrame>;
const dock = () => within(screen.getByRole("region"));

async function queued() {
  const view = await act(async () => render(page()));
  fireEvent.click(screen.getByRole("button", { name: "Queue Lease.pdf" }));
  await screen.findByRole("progressbar", { name: "Sending Lease.pdf" });
  return view;
}

async function go(view: ReturnType<typeof render>, change: () => void) {
  change();
  await act(async () => { view.rerender(page()); });
}

describe("the queue", () => {
  it("keeps going while the person looks at the home page, and is there when they come back", async () => {
    const view = await queued();
    await go(view, () => { auth.path = "/"; });
    expect(screen.getByRole("heading", { name: "Home" })).toBeInTheDocument();

    await act(async () => finish());
    await go(view, () => { auth.path = "/files"; });
    expect(cutOff).toBe(false);
    expect(uploadInParts).toHaveBeenCalledTimes(1);
    expect(dock().getByText("Added 1 file, 3 passages.")).toBeInTheDocument();
  });

  it("stops when its owner is signed out, and shows them what did not go once they are back", async () => {
    const view = await queued();
    await go(view, () => { auth.status = "anonymous"; auth.path = "/login"; });
    expect(cutOff).toBe(true);

    await go(view, () => { auth.status = "authenticated"; auth.path = "/files"; });
    expect(dock().getByText(SIGNED_OUT)).toBeInTheDocument();
    uploadInParts.mockResolvedValueOnce(added(["Lease.pdf"]));
    fireEvent.click(dock().getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(dock().getByText("Added 1 file, 3 passages.")).toBeInTheDocument());
  });
});

describe("signing out", () => {
  const menu = () => fireEvent.click(screen.getByRole("button", { name: "Account: Ann" }));

  it("asks first while files are still on their way, and stops them only when told to", async () => {
    let cutOffBeforeSignOut: boolean | null = null;
    auth.logout = vi.fn(() => { cutOffBeforeSignOut = cutOff; });
    await queued();
    menu();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    const question = screen.getByRole("group", { name: "Files are still being added. Sign out and stop them?" });
    expect(within(question).getByRole("button", { name: "Keep adding" })).toHaveFocus();
    fireEvent.click(within(question).getByRole("button", { name: "Keep adding" }));
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus();
    expect(auth.logout).not.toHaveBeenCalled();
    expect(cutOff).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.click(within(screen.getByRole("group")).getByRole("button", { name: "Stop and sign out" }));
    await waitFor(() => expect(auth.logout).toHaveBeenCalledTimes(1));
    expect(cutOffBeforeSignOut).toBe(true);
  });

  it("goes at once when nothing is waiting to go", async () => {
    auth.logout = vi.fn();
    await act(async () => { render(page()); });
    menu();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(auth.logout).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("group")).toBeNull();
  });
});
