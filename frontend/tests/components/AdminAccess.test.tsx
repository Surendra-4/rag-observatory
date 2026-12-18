import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { Header } from "@/components/layout/Header";
import { IngestForm } from "@/components/ingest/IngestForm";
import { documentsApi, ingestApi, statusApi } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";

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

async function ingestText({ replace = false } = {}) {
  const spy = vi.spyOn(ingestApi, "ingestText").mockResolvedValue({
    successes: [], failures: [], chunks: 1, documents_ingested: 1, request_id: "r",
  });
  spy.mockClear(); // spying twice returns the same spy, calls included
  render(<IngestForm />);
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "First paragraph.\n\nSecond one." } });
  if (replace) fireEvent.click(screen.getByLabelText("Delete everything else in the library first"));
  fireEvent.click(screen.getByRole("button", { name: replace ? "Delete the rest and add" : "Add to the library" }));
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

  it("adds to the library and is never offered to replace it", async () => {
    expect((await ingestText()).reset).toBe(false);
    expect(screen.queryByLabelText("Delete everything else in the library first")).toBeNull();
  });

  it("keeps pasted text together as one named document", async () => {
    const sent = await ingestText();
    expect(sent.documents).toEqual(["First paragraph.\n\nSecond one."]);
    expect(sent.metadatas).toEqual([{ document_name: "First paragraph." }]);
  });

  it("is told that the library is shared", () => {
    render(<IngestForm />);
    expect(screen.getByText(/Everyone with an account can search what you add/)).toBeInTheDocument();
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
});
