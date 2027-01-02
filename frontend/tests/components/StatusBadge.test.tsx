import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StatusBadge } from "@/components/layout/StatusBadge";
import { ToastProvider } from "@/components/ui/Toast";
import { statusApi } from "@/lib/api";

// The account menu is opened again and again: what it says of the server is not to be spoken each time.

afterEach(() => vi.restoreAllMocks());

const heard = () => screen.queryAllByRole("status").map((region) => region.textContent).join(" ");

describe("the line that says whether the server runs", () => {
  it("is a live region where it is part of the page", async () => {
    vi.spyOn(statusApi, "getHealth").mockResolvedValue({} as never);
    render(<ToastProvider><StatusBadge /></ToastProvider>);
    await waitFor(() => expect(screen.getByText("Server is running")).toHaveAttribute("role", "status"));
  });

  it("is not spoken of where it stands in a menu and all is well", async () => {
    vi.spyOn(statusApi, "getHealth").mockResolvedValue({} as never);
    render(<ToastProvider><StatusBadge unsaid /></ToastProvider>);
    await waitFor(() => expect(screen.getByText("Server is running")).not.toHaveAttribute("role"));
    expect(heard()).not.toContain("Server");
  });

  it("is spoken of there when the server cannot be reached", async () => {
    vi.spyOn(statusApi, "getHealth").mockRejectedValue(new Error("offline"));
    render(<ToastProvider><StatusBadge unsaid /></ToastProvider>);
    await waitFor(() => expect(heard()).toContain("Server can't be reached"));
  });
});
