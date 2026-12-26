import { vi } from "vitest";
import { heldToThePages } from "./heldToThePage";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: false, status: "loading", user: null }) }));

heldToThePages();
