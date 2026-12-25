import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import IndexesRoute from "@/app/indexes/page";
import { AskProvider } from "@/lib/ask/AskContext";
import { ApiError, documentsApi, indexesApi, labApi, statusApi, type StatusResponse } from "@/lib/api";

const auth = vi.hoisted(() => ({ user: { id: "u", email: "sam@example.com", is_admin: false } }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ usePathname: () => "/indexes", useRouter: () => ({ replace: () => {}, push: () => {} }) }));

/** What was asked of the server beside the calls that a test answers. Nothing comes back for it. */
let asked: string[];

beforeEach(() => {
  auth.user = { ...auth.user, is_admin: false };
  asked = [];
  vi.stubGlobal("fetch", (address: string) => { asked.push(address); return new Promise(() => {}); });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the Indexes room", () => {
  async function open() {
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
    vi.spyOn(labApi, "getAllVectors").mockResolvedValue({ model: "m", vectors: { data: new Float32Array(), dim: 384, count: 0 }, passages: [], leftOut: 0 });
    await act(async () => { render(<AskProvider><IndexesRoute /></AskProvider>); });
  }

  it("opens for a member, without asking the server for what only the admin may see", async () => {
    vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: false } as StatusResponse);
    const list = vi.spyOn(indexesApi, "listIndexes").mockRejectedValue(new ApiError({ status: 403, code: "http_403", message: "Only the admin can do this." }));
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Indexes" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(asked.filter((address) => /\/(indexes|jobs)/.test(address))).toEqual([]);
  });

  it("still has the server's own indexes for the admin", async () => {
    auth.user = { ...auth.user, is_admin: true };
    vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: false } as StatusResponse);
    vi.spyOn(indexesApi, "listRecipes").mockResolvedValue({ recipes: [], request_id: "r" });
    const list = vi.spyOn(indexesApi, "listIndexes").mockResolvedValue({ indexes: [], request_id: "r" });
    await open();
    expect(list).toHaveBeenCalled();
  });
});
