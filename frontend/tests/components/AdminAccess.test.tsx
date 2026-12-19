import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { Header } from "@/components/layout/Header";
import { IngestForm } from "@/components/ingest/IngestForm";
import { documentsApi, ingestApi, statusApi } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";

const auth = vi.hoisted(() => ({ is_admin: false, path: "/" }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    status: "authenticated",
    ready: true,
    user: { id: "u", email: "u@example.com", is_admin: auth.is_admin },
    logout: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => auth.path,
  useRouter: () => ({ replace: () => {}, push: () => {} }),
}));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

/** Where the form always is in the app: inside the queue it hands files to. */
const inApp = ({ children }: { children: React.ReactNode }) => <AskProvider><UploadsProvider account="u">{children}</UploadsProvider></AskProvider>;

async function ingestText({ replace = false, share = false } = {}) {
  const spy = vi.spyOn(ingestApi, "ingestText").mockResolvedValue({
    successes: [], failures: [], chunks: 1, documents_ingested: 1, request_id: "r",
  });
  spy.mockClear(); // spying twice returns the same spy, calls included
  render(<IngestForm />, { wrapper: inApp });
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "First paragraph.\n\nSecond one." } });
  if (share) fireEvent.click(screen.getByLabelText("Share with everyone on this server"));
  if (replace) fireEvent.click(screen.getByLabelText(/^Delete every file on this server first/));
  fireEvent.click(screen.getByRole("button", { name: replace ? "Delete everything and add" : "Add to the library" }));
  await waitFor(() => expect(spy).toHaveBeenCalled());
  return spy.mock.calls[0][0];
}

beforeEach(() => {
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
});

describe("member", () => {
  beforeEach(() => {
    auth.is_admin = false;
    auth.path = "/";
  });

  it("is not offered admin pages", () => {
    render(<AskProvider><Header /></AskProvider>);
    expect(screen.getAllByRole("link", { name: "Files" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /Settings/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Traces/ })).toBeNull();
  });

  it("sees a notice instead of an admin page", () => {
    auth.path = "/settings";
    render(<AppFrame>secret settings</AppFrame>);
    expect(screen.getByText(/Only the admin account/)).toBeInTheDocument();
    expect(screen.queryByText("secret settings")).toBeNull();
  });

  it("adds files of their own and is never offered to replace or share", async () => {
    const sent = await ingestText();
    expect([sent.reset, sent.share]).toEqual([false, false]);
    expect(screen.queryByLabelText(/^Delete every file on this server first/)).toBeNull();
    expect(screen.queryByLabelText("Share with everyone on this server")).toBeNull();
  });

  it("keeps pasted text together as one named document", async () => {
    const sent = await ingestText();
    expect(sent.documents).toEqual(["First paragraph.\n\nSecond one."]);
    expect(sent.metadatas).toEqual([{ document_name: "First paragraph." }]);
  });

  it("is told that what they add is theirs alone", () => {
    render(<IngestForm />, { wrapper: inApp });
    expect(screen.getByText("Only you can search what you add.")).toBeInTheDocument();
  });
});

describe("admin", () => {
  beforeEach(() => {
    auth.is_admin = true;
    auth.path = "/settings";
  });

  it("can open admin pages", () => {
    render(<AppFrame>secret settings</AppFrame>);
    expect(screen.getByText("secret settings")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Settings/ }).length).toBeGreaterThan(0);
  });

  it("replaces the library only when asked to", async () => {
    expect((await ingestText()).reset).toBe(false);
    cleanup();
    expect((await ingestText({ replace: true })).reset).toBe(true);
  });

  it("keeps files private unless it chooses to share them, and says which", async () => {
    expect((await ingestText()).share).toBe(false);
    cleanup();
    expect((await ingestText({ share: true })).share).toBe(true);
    cleanup();

    render(<IngestForm />, { wrapper: inApp });
    fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Something." } });
    expect(screen.getByText("Only you can search what you add.")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Share with everyone on this server"));
    expect(screen.getByText("Everyone with an account will be able to search these.")).toBeInTheDocument();
  });
});
