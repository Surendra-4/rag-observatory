import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { Header } from "@/components/layout/Header";
import { IngestForm } from "@/components/ingest/IngestForm";
import { ingestApi } from "@/lib/api";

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
  useRouter: () => ({ replace: () => {} }),
}));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

async function ingestText() {
  const spy = vi.spyOn(ingestApi, "ingestText").mockResolvedValue({
    successes: [], failures: [], chunks: 1, documents_ingested: 1, request_id: "r",
  });
  render(<IngestForm />);
  fireEvent.click(screen.getByRole("tab", { name: "Paste text" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Ingest" }));
  await waitFor(() => expect(spy).toHaveBeenCalled());
  return spy.mock.calls[0][0];
}

describe("member", () => {
  beforeEach(() => {
    auth.is_admin = false;
    auth.path = "/";
  });

  it("is not offered admin pages", () => {
    render(<Header />);
    expect(screen.getAllByRole("link", { name: /Search/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /Settings/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Traces/ })).toBeNull();
  });

  it("sees a notice instead of an admin page", () => {
    auth.path = "/settings";
    render(<AppFrame>secret settings</AppFrame>);
    expect(screen.getByText(/Only the admin account/)).toBeInTheDocument();
    expect(screen.queryByText("secret settings")).toBeNull();
  });

  it("adds documents without replacing the index", async () => {
    expect((await ingestText()).reset).toBe(false);
    expect(screen.queryByRole("checkbox")).toBeNull();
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

  it("replaces the index by default", async () => {
    expect((await ingestText()).reset).toBe(true);
    expect(screen.getByRole("checkbox")).toBeChecked();
  });
});
