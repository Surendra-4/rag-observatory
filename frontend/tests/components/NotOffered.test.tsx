import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AnswerBody } from "@/components/ask/AnswerCard";
import { ChatModelState } from "@/components/settings/ChatModelState";
import type { StudySetup } from "@/lib/api/study";
import { HOSTED } from "../setup/serverSetup";

// The sentence of src/where_offered.py.
const WHY = "Answers are not offered where you are, because the chat model’s company does not offer its service there. The pages to read are open.";

/** How a server is set up, as it tells whoever asks from where its chat model is not offered. */
const SETUP: StudySetup = {
  ...HOSTED,
  chat_model: { provider: "made-up", provider_label: "Made Up", model: "a-model" },
  left_out: [{ step: "answer", reason: "not_offered_here", why: WHY }],
};
vi.mock("@/lib/hooks/useSetup", () => ({ useSetup: () => ({ setup: SETUP, loading: false, error: null, reload: () => {} }) }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", is_admin: true } }) }));
/** A question that was refused before anything was searched. */
vi.mock("@/lib/ask/AskContext", () => ({
  useAsk: () => ({
    asked: { question: "How long?", mode: "answer", lookIn: null },
    answer: { state: "error", errorMessage: WHY, answer: "", sources: [], steps: null, asksAgainAt: null, waitsFor: null, cutOff: false },
    passages: { results: null, steps: null, error: null, busy: false },
  }),
}));

describe("where the chat model is not offered", () => {
  it("says calmly that there is no written answer here, and offers nothing to set up", () => {
    render(<AnswerBody onCite={() => {}} lit={null} />);
    const said = screen.getByRole("alert");
    expect(said).toHaveTextContent("No written answer here.");
    expect(said).toHaveTextContent(WHY);
    expect(said).not.toHaveTextContent("couldn’t be written");
    expect(screen.queryByRole("link")).toBeNull(); // not even for the admin: there is nothing to change
    expect(said.querySelector(".text-danger")).toBeNull();
  });

  it("says in Settings that the model is not offered, and not that it cannot answer now", () => {
    render(<ChatModelState />);
    expect(screen.getByText("is not offered where you are, so a question only brings up passages.")).toBeInTheDocument();
    expect(screen.queryByText(/cannot answer now/)).toBeNull();
  });
});
