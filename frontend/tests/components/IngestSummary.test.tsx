import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IngestForm } from "@/components/ingest/IngestForm";
import { ingestApi, statusApi } from "@/lib/api";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", email: "u@example.com", is_admin: true } }) }));

const OLDER = "They take the place of 59 older ones, because the file is now cut differently.";

beforeEach(() => {
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  // 59 passages went for these, whether the text was there before or everything was deleted first.
  vi.spyOn(ingestApi, "ingestText").mockResolvedValue({ successes: ["Rules"], failures: [], chunks: 119, chunks_replaced: 59, documents_ingested: 1, request_id: "r" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function paste({ emptying }: { emptying: boolean }) {
  render(<UploadsProvider account="u"><IngestForm /></UploadsProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "No dogs in the hall." } });
  if (emptying) fireEvent.click(screen.getByLabelText(/^Delete every file on this server first/));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: emptying ? "Delete everything and add" : "Add to the library" })); });
}

it("says after pasted text what was added and what it took the place of, with the way to ask about it", async () => {
  await paste({ emptying: false });
  expect(screen.getByRole("status")).toHaveTextContent(`Added 1 file, 119 passages.${OLDER}Ask a question`);
  expect(screen.getByRole("link", { name: "Ask a question" })).toHaveAttribute("href", "/ask");
});

it("names what was added but not whole, with what is missing", async () => {
  vi.mocked(ingestApi.ingestText).mockResolvedValue({
    successes: ["Rules"], failures: [], incomplete: [{ path: "/tmp/up_1/Rules", reason: "Some characters could not be read." }], chunks: 119, documents_ingested: 1, request_id: "r",
  });
  await paste({ emptying: false });
  expect(screen.getByRole("status")).toHaveTextContent("Added 1 file, 119 passages.Ask a question1 file was added, but not whole:RulesSome characters could not be read.");
});

it("says so when stored indexes may still hold some of the old library", async () => {
  vi.mocked(ingestApi.ingestText).mockResolvedValue({ successes: ["Rules"], failures: [], chunks: 119, chunks_replaced: 59, not_cleaned: 1, documents_ingested: 1, request_id: "r" });
  await paste({ emptying: true });
  expect(screen.getByRole("status")).toHaveTextContent("The old library was replaced. 1 place on the server could not be cleaned and may still hold its text. The server’s log says which.");
});

it("does not call it a new cut when everything was deleted first, as asked", async () => {
  await paste({ emptying: true });
  expect(screen.getByRole("status")).toHaveTextContent(/^Added 1 file, 119 passages\.Ask a question$/);
});
