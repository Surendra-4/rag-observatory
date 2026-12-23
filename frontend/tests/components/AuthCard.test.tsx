import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  getProviders: vi.fn(),
  login: vi.fn(),
  signup: vi.fn(),
  confirmSignup: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...real,
    authApi: { ...real.authApi, getProviders: mocks.getProviders, oauthStartUrl: (p: string) => `http://b/${p}` },
  };
});

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ login: mocks.login, signup: mocks.signup, confirmSignup: mocks.confirmSignup }),
}));

import { AuthCard } from "@/components/auth/AuthCard";

beforeEach(() => {
  window.sessionStorage.clear();
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.getProviders.mockResolvedValue({ google: true, github: true, password: true, auth_required: true });
});

afterEach(() => vi.restoreAllMocks());

describe("AuthCard", () => {
  it("renders the login form with social buttons", async () => {
    render(<AuthCard mode="login" />);
    expect(screen.getByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /continue with google/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /continue with github/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
  });

  it("submits login credentials and redirects", async () => {
    mocks.login.mockResolvedValue(undefined);
    render(<AuthCard mode="login" />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(mocks.login).toHaveBeenCalledWith("a@b.com", "password123"));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/ask"));
  });

  it("shows an error when login fails", async () => {
    const { ApiError } = await import("@/lib/api");
    mocks.login.mockRejectedValue(new ApiError({ status: 401, code: "invalid_credentials", message: "Invalid email or password." }));
    render(<AuthCard mode="login" />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrongpass1" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid email or password/i);
  });

  it("signup mode shows the name field and a create button", async () => {
    render(<AuthCard mode="signup" />);
    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });
});

describe("signing up where addresses are confirmed", () => {
  const KEY = "vf_waiting_signup";
  const sent = (n = 1) => ({ signup_id: `id-${n}`, email: "a@b.com", expires_in: 3600, request_id: "r" });
  const typeIn = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  beforeEach(() => {
    mocks.getProviders.mockResolvedValue({ google: true, github: true, password: true, auth_required: true, confirm_email: true });
    mocks.signup.mockResolvedValue(sent());
    mocks.confirmSignup.mockResolvedValue(undefined);
  });

  async function toTheCode() {
    render(<AuthCard mode="signup" />);
    typeIn("Name", "Ann");
    typeIn("Email", "A@b.com");
    typeIn("Password", "password123");
    press("Create account");
    await screen.findByRole("heading", { name: "Check your email" });
  }

  it("says beforehand that a code will come, only where one will", async () => {
    const { unmount } = render(<AuthCard mode="signup" />);
    expect(await screen.findByText("We’ll send a code there to confirm it’s yours.")).toBeInTheDocument();
    unmount();
    mocks.getProviders.mockResolvedValue({ google: false, github: true, password: true, auth_required: true });
    render(<AuthCard mode="signup" />);
    expect(await screen.findByRole("button", { name: /continue with github/i })).toBeInTheDocument();
    expect(screen.queryByText(/send a code/)).toBeNull();
  });

  it("asks for the code, and goes on once it is right", async () => {
    await toTheCode();
    expect(mocks.replace).not.toHaveBeenCalled();
    const code = screen.getByLabelText("Code");
    expect(code).toHaveFocus();
    expect(code).toHaveAttribute("autocomplete", "one-time-code");
    expect(code).toHaveAccessibleDescription(/We sent a code to a@b\.com ?\. Type it here to finish signing up\./);
    typeIn("Code", "1234 5678");
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-1", "1234 5678"));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/ask"));
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it("goes straight on where the server asks for no code", async () => {
    mocks.signup.mockResolvedValue(null);
    render(<AuthCard mode="signup" />);
    typeIn("Email", "a@b.com");
    typeIn("Password", "password123");
    press("Create account");
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/ask"));
    expect(screen.queryByLabelText("Code")).toBeNull();
  });

  it("shows why a code was refused, and stays to take another", async () => {
    const { ApiError } = await import("@/lib/api");
    mocks.confirmSignup.mockRejectedValueOnce(new ApiError({ status: 400, code: "wrong_code", message: "That is not the code we sent. You have 4 tries left." }));
    await toTheCode();
    typeIn("Code", "11111111");
    press("Confirm");
    expect(await screen.findByRole("alert")).toHaveTextContent("You have 4 tries left.");
    expect(mocks.replace).not.toHaveBeenCalled();
    typeIn("Code", "12345678");
    press("Confirm");
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/ask"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the step, but never the password, through a reload", async () => {
    await toTheCode();
    const kept = window.sessionStorage.getItem(KEY) ?? "";
    expect(JSON.parse(kept)).toMatchObject({ id: "id-1", email: "a@b.com" });
    expect(kept).not.toMatch(/password123|Ann/);
    cleanup();
    render(<AuthCard mode="signup" />);
    typeIn("Code", "12345678");
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-1", "12345678"));
  });

  it("forgets a code that has run out, and anything else under that name", () => {
    for (const kept of [JSON.stringify({ id: "x", email: "a@b.com", until: Date.now() - 1 }), "{", JSON.stringify({ id: 1 })]) {
      window.sessionStorage.setItem(KEY, kept);
      const { unmount } = render(<AuthCard mode="signup" />);
      expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
      expect(window.sessionStorage.getItem(KEY)).toBeNull();
      unmount();
    }
  });

  it("is for signing up only: the sign-in page stays itself", async () => {
    await toTheCode();
    cleanup();
    render(<AuthCard mode="login" />);
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
  });

  it("sends a new code, which the next try uses", async () => {
    await toTheCode();
    typeIn("Code", "1234");
    mocks.signup.mockResolvedValue(sent(2));
    press("send a new code");
    expect(await screen.findByText("We sent a new code. Use the one in the newest email.")).toBeInTheDocument();
    expect(mocks.signup).toHaveBeenLastCalledWith("A@b.com", "password123", "Ann");
    expect(screen.getByLabelText("Code")).toHaveValue("");
    typeIn("Code", "87654321");
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-2", "87654321"));
  });

  it("says that a further code is going out, and then that it went", async () => {
    await toTheCode();
    mocks.signup.mockResolvedValue(sent(2));
    press("send a new code");
    expect(await screen.findByText("We sent a new code. Use the one in the newest email.")).toBeInTheDocument();

    // A third. The words change while it goes out, or nobody would see or hear that anything happened.
    let arrive = (_: unknown) => {};
    mocks.signup.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    press("send a new code");
    expect(await screen.findByText("Sending a new code…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Confirm" })).not.toHaveAttribute("aria-busy"); // nothing is being confirmed
    await act(async () => { arrive(sent(3)); });
    expect(screen.getByRole("status")).toHaveTextContent("We sent a new code. Use the one in the newest email.");
    typeIn("Code", "87654321");
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-3", "87654321"));
  });

  it("leaves the first code working when no second one could be sent", async () => {
    const { ApiError } = await import("@/lib/api");
    await toTheCode();
    mocks.signup.mockRejectedValue(new ApiError({ status: 503, code: "service_unavailable", message: "The email with your code could not be sent." }));
    press("send a new code");
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be sent");
    typeIn("Code", "12345678");
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-1", "12345678"));
  });

  it("asks for the password again when a reload has lost it", async () => {
    await toTheCode();
    cleanup();
    mocks.signup.mockClear();
    render(<AuthCard mode="signup" />);
    press("send a new code");
    expect(screen.getByRole("status")).toHaveTextContent("Type your password again, and we’ll send you a new code.");
    expect(screen.getByLabelText("Email")).toHaveValue("a@b.com");
    expect(mocks.signup).not.toHaveBeenCalled();
    typeIn("Password", "password123");
    press("Create account");
    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
  });

  it("goes back to correct the address, with everything else still there", async () => {
    await toTheCode();
    press("change the address");
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("A@b.com");
    expect(screen.getByLabelText("Password")).toHaveValue("password123");
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    mocks.signup.mockResolvedValue({ ...sent(3), email: "ann@b.com" });
    typeIn("Email", "ann@b.com");
    press("Create account");
    expect(await screen.findByText("ann@b.com")).toBeInTheDocument();
    expect(screen.queryByText(/We sent a new code/)).toBeNull();
  });
});
