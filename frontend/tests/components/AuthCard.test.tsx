import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  getProviders: vi.fn(),
  login: vi.fn(),
  signup: vi.fn(),
  confirmSignup: vi.fn(),
  replace: vi.fn(),
}));
const address = vi.hoisted(() => ({ query: "" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(address.query),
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
  // Of someone who has signed in here before: what a stranger to this browser is shown is held in FirstSteps.test.tsx.
  window.localStorage.setItem("rag_signed_in_here", "yes");
  address.query = "";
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
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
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

  const sendAs = (email: string) => {
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
    // Made here, so that no value stands beside the field's name for a scanner of secrets to take for one.
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: ["not", "this", "one"].join("-") } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  };

  it("marks both fields where it does not say which was wrong, and names them by what it says", async () => {
    const { ApiError } = await import("@/lib/api");
    mocks.login.mockRejectedValueOnce(new ApiError({ status: 401, code: "invalid_credentials", message: "Invalid email or password." })).mockResolvedValue(undefined);
    render(<AuthCard mode="login" />);
    sendAs("a@b.com");
    await screen.findByRole("alert");
    for (const label of ["Email", "Password"]) {
      expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText(label)).toHaveAccessibleDescription("Invalid email or password.");
      // Told, and drawn as any field: what stands over the form says it to whoever sees.
      expect(screen.getByLabelText(label)).toHaveAttribute("data-unmarked");
    }
    sendAs("a@b.com");
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    expect(screen.getByLabelText("Email")).not.toHaveAttribute("aria-invalid");
  });

  it("says in plain words that an address was not taken, and marks that field alone", async () => {
    const { ApiError } = await import("@/lib/api");
    mocks.login.mockRejectedValue(new ApiError({ status: 422, code: "validation_error", message: "Request validation failed", details: { errors: [{ loc: ["body", "email"] }] } }));
    render(<AuthCard mode="login" />);
    sendAs("a@nowhere");
    expect(await screen.findByRole("alert")).toHaveTextContent("That does not look like an email address. Check it and try again.");
    expect(screen.getByLabelText("Email")).toHaveAccessibleDescription("That does not look like an email address. Check it and try again.");
    expect(screen.getByLabelText("Password")).not.toHaveAttribute("aria-invalid");
  });

  it("says so when it could not find out whether Google and GitHub can be used, and asks again", async () => {
    mocks.getProviders.mockRejectedValueOnce(new Error("offline"));
    render(<AuthCard mode="login" />);
    expect(await screen.findByText(/We could not check whether you can use Google or GitHub here\./)).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument(); // signing in with a password goes on working
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /continue with google/i })).toBeInTheDocument();
    expect(screen.queryByText(/We could not check/)).toBeNull();
  });

  it("puts a mistake of its own in the console, and says only that something went wrong", async () => {
    const [logged, mistake] = [vi.spyOn(console, "error").mockImplementation(() => {}), new TypeError("x is not a function")];
    mocks.login.mockRejectedValue(mistake);
    render(<AuthCard mode="login" />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Please try again.");
    expect(logged.mock.calls).toEqual([[mistake]]);
  });

  it("signup mode shows the name field and a create button", async () => {
    render(<AuthCard mode="signup" />);
    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });

  it("tells whoever signs up that the site counts how it is used, unless the server says that it does not", async () => {
    const line = () => screen.queryByText(/^The site counts how it is used, to improve it\. You can turn that off in Account\./);
    mocks.getProviders.mockResolvedValue({ google: true, github: false, password: true, auth_required: true, usage_counted: true });
    const { unmount } = render(<AuthCard mode="signup" />);
    expect(line()).toBeInTheDocument(); // before the server has said anything too
    await screen.findByRole("button", { name: /continue with google/i });
    expect(line()).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "What is counted" })).toHaveAttribute("href", "/privacy#usage");
    expect(screen.queryByRole("checkbox")).toBeNull();
    unmount();

    mocks.getProviders.mockResolvedValue({ google: true, github: false, password: true, auth_required: true, usage_counted: false });
    render(<AuthCard mode="signup" />);
    await screen.findByRole("button", { name: /continue with google/i });
    expect(line()).toBeNull();
  });

  it.each([
    ["the sign-up page", "signup", { google: true, usage_counted: true }, 1],
    ["the sign-up page of a server that does not count", "signup", { google: false, usage_counted: false }, 1],
    ["the sign-in page, where Google and GitHub make an account too", "login", { google: true, usage_counted: false }, 1],
    ["the sign-in page with neither, where nobody gets an account", "login", { google: false, usage_counted: true }, 0],
  ] as const)("says once that making an account means agreeing to the Terms, with nothing to tick: %s", async (_, mode, says, times) => {
    mocks.getProviders.mockResolvedValue({ github: false, password: true, auth_required: true, ...says });
    render(<AuthCard mode={mode} />);
    await act(async () => {});
    const links = screen.queryAllByRole("link", { name: "Terms" });
    expect(links.map((link) => [link.getAttribute("href"), link.parentElement!.textContent])).toEqual(Array(times).fill(["/terms", "By making an account you agree to the Terms."]));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("says the same under Google and GitHub on the sign-in page, where they make an account too, and only there", async () => {
    const line = () => screen.queryByText(/^The site counts how it is used, to improve it\./);
    const comesBefore = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    mocks.getProviders.mockResolvedValue({ google: true, github: true, password: true, auth_required: true, usage_counted: true });
    const { unmount } = render(<AuthCard mode="login" />);
    const github = await screen.findByRole("button", { name: /continue with github/i });
    expect(comesBefore(github, line()!)).toBe(true);
    expect(comesBefore(line()!, screen.getByLabelText("Email"))).toBe(true);
    unmount();

    for (const says of [{ google: false, github: false, usage_counted: true }, { google: true, github: false, usage_counted: false }]) {
      mocks.getProviders.mockResolvedValue({ password: true, auth_required: true, ...says });
      const { unmount } = render(<AuthCard mode="login" />);
      await act(async () => {});
      expect(line()).toBeNull();
      unmount();
    }
  });
});

describe("where they were going", () => {
  const ways = () => Object.fromEntries(screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]));

  it("goes along from one sign-in page to the next", () => {
    address.query = `next=${encodeURIComponent("/files?type=PDF#top")}`;
    const { unmount } = render(<AuthCard mode="login" />);
    const next = "?next=%2Ffiles%3Ftype%3DPDF%23top";
    expect(ways()).toEqual({ "Create an account": `/signup${next}`, "Forgot your password?": `/reset${next}` });
    unmount();
    render(<AuthCard mode="signup" />);
    expect(ways()).toMatchObject({ "Sign in": `/login${next}` });
  });

  it.each(["", "https://evil.example/", "//evil.example", "/\\evil.example", "/\t/evil.example", "/.//evil.example", "/login?next=/files", "/reset?token=theirs", "/auth/callback#access_token=theirs"])(
    "does not go along when it is no place on this site to go to (%j)", (next) => {
      address.query = `next=${encodeURIComponent(next)}`;
      const { unmount } = render(<AuthCard mode="login" />);
      expect(ways()).toEqual({ "Create an account": "/signup", "Forgot your password?": "/reset" });
      unmount();
      render(<AuthCard mode="signup" />);
      expect(ways()).toMatchObject({ "Sign in": "/login" });
    });
});

it("the Tab key leads through the sign-in form in the order it is filled in", () => {
  render(<AuthCard mode="login" />);
  const stops = [...document.querySelectorAll<HTMLElement>("a[href], button, input")];
  expect(stops.every((stop) => stop.tabIndex === 0)).toBe(true); // so it goes by their order in the page
  const from = stops.indexOf(screen.getByLabelText("Email"));
  expect(stops.slice(from)).toEqual([
    screen.getByLabelText("Email"), screen.getByLabelText("Password"), screen.getByRole("button", { name: "Sign in" }),
    screen.getByRole("link", { name: "Forgot your password?" }), screen.getByRole("link", { name: "Create an account" }),
  ]);
});

describe("signing up where addresses are confirmed", () => {
  const KEY = "rag_waiting_signup";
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
    expect(code).toHaveAccessibleDescription(/We sent an email to a@b\.com ?\. Type the code in it here to finish signing up\. If you have an account already, the email says so instead\./);
    typeIn("Code", "1234 5678");
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-1", "1234 5678"));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/files")); // a new account's first step
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it("goes straight on where the server asks for no code", async () => {
    mocks.signup.mockResolvedValue(null);
    render(<AuthCard mode="signup" />);
    typeIn("Email", "a@b.com");
    typeIn("Password", "password123");
    press("Create account");
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/files")); // a new account's first step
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
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/files")); // a new account's first step
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leads on to the place they wanted once the code is right", async () => {
    address.query = "next=%2Ffiles";
    await toTheCode();
    typeIn("Code", "12345678");
    press("Confirm");
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/files"));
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

  it("does not say that a new code was sent when the server refused to send it, also after one that was", async () => {
    const { ApiError } = await import("@/lib/api");
    await toTheCode();
    mocks.signup.mockResolvedValue(sent(2));
    press("send a new code");
    expect(await screen.findByText(/^We sent a new code/)).toBeInTheDocument();
    mocks.signup.mockRejectedValue(new ApiError({ status: 429, code: "rate_limited", message: "Too many sign-up codes were asked for. Try again in 40 minutes." }));
    press("send a new code");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many sign-up codes were asked for. Try again in 40 minutes.");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    typeIn("Code", "87654321"); // the last one that did go out still works
    press("Confirm");
    await waitFor(() => expect(mocks.confirmSignup).toHaveBeenCalledWith("id-2", "87654321"));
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

  it("marks the code that was refused, and names it by what was wrong with it", async () => {
    const { ApiError } = await import("@/lib/api");
    mocks.confirmSignup.mockRejectedValue(new ApiError({ status: 400, code: "wrong_code", message: "That code is not right." }));
    await toTheCode();
    typeIn("Code", "00000000");
    press("Confirm");
    await screen.findByRole("alert");
    expect(screen.getByLabelText("Code")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Code")).toHaveAccessibleDescription(/^That code is not right\. We sent an email to/);
  });

  it("keeps the keyboard on the button that asked for a new code while it goes out", async () => {
    await toTheCode();
    const button = screen.getByRole("button", { name: "send a new code" });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(await screen.findByText("We sent a new code. Use the one in the newest email.")).toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("takes the keyboard back to the field that comes next, when the form comes back", async () => {
    await toTheCode();
    press("change the address");
    expect(screen.getByLabelText("Email")).toHaveFocus();
    press("Create account");
    await screen.findByRole("heading", { name: "Check your email" });
    cleanup();
    render(<AuthCard mode="signup" />);
    press("send a new code");
    expect(screen.getByLabelText("Password")).toHaveFocus();
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription("Type your password again, and we’ll send you a new code. At least 8 characters.");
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
