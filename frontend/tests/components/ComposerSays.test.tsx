import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setToken } from "@/lib/auth/token";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";
import { signInAs } from "../setup/accountServer";
import { standInForFetch } from "../unit/studyServer";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "asha", is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  signInAs("asha");
  standInForFetch(({ path }) => (path === "/api/v1/documents" ? { documents: [{ doc_id: "lease", document_name: "lease.pdf", chunk_count: 1 }], total_documents: 1, total_chunks: 1, request_id: "r" }
    : path === "/api/v1/status" ? { library_problem: null }
    : { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, jobs: [], request_id: "r" }));
});
afterEach(() => {
  setToken(null);
  vi.unstubAllGlobals();
});

let ctx: ReturnType<typeof useAsk>;
function Room() {
  ctx = useAsk();
  return <AskPage />;
}

describe("what is said by the question box", () => {
  it("is that an AI answers and no person, that it can be wrong and to check the passages, whatever is chosen", async () => {
    await act(async () => { render(<UploadsProvider account="asha"><AskProvider><main id="main" tabIndex={-1}><Room /></main></AskProvider></UploadsProvider>); });
    const form = screen.getByRole("textbox", { name: "Question" }).closest("form")!;
    const said = () => within(form).getByText("Answers are written by AI and can be wrong. Check the passages.");
    expect(said()).toBeInTheDocument();
    // It neither comes nor goes, so the box does not move.
    await act(async () => ctx.setMode("passages"));
    expect(said()).toBeInTheDocument();
  });
});
