import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExampleThread } from "@/components/home/ExampleThread";
import type { PassageMapProps } from "@/components/lab/PassageMap";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import type { ExampleQuestion } from "@/lib/example/types";
import { ChannelWorker } from "../../unit/lab/channelWorker";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ status: "anonymous", user: null }) }));
const drawn = vi.hoisted(() => ({ with: null as PassageMapProps | null }));
vi.mock("@/components/lab/PassageMap", async (original) => {
  const { PassageMap } = await original<typeof import("@/components/lab/PassageMap")>();
  return { PassageMap: (props: PassageMapProps) => { drawn.with = props; return <PassageMap {...props} />; } };
});

const [food, sleep] = questionsFile as unknown as ExampleQuestion[];
const file = readFileSync(path.join(__dirname, "../../../public", libraryFile.vectors));
let requests: string[];
let online: boolean;

beforeEach(() => {
  requests = [];
  online = true;
  vi.stubGlobal("Worker", ChannelWorker);
  vi.stubGlobal("fetch", async (address: string) => {
    requests.push(address);
    if (!online) throw new TypeError("network error");
    return new Response(new Uint8Array(file));
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SOON = { timeout: 20_000 };
const theMap = () => screen.findByRole("application", { name: "Map of this search" }, SOON);
const thread = (asked: ExampleQuestion, turn = 0) => <ExampleThread asked={asked} turn={turn} onShow={() => {}} />;
/** The passages the map marks, in order, by the ids of the steps. */
const marked = () => drawn.with!.found!.map(({ id }) => libraryFile.passages[id].chunk_id);
const listed = ({ steps }: ExampleQuestion) => steps.meaning_search.lists[0].passages.map(({ chunk_id }) => chunk_id);

it("shows on the home page's example where the question landed, once someone opens meaning search and asks for the map", async () => {
  const { rerender } = render(thread(food));
  fireEvent.click(screen.getByText("Meaning search", { selector: "button" }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(requests).toEqual([]); // nothing is fetched for a map that nobody asked for

  // The first try finds no server.
  online = false;
  fireEvent.click(screen.getByRole("button", { name: "Show the map" }));
  const alert = await screen.findByRole("alert", undefined, SOON);
  expect(alert).toHaveTextContent("The map could not be drawnThe example did not arrive. Check your connection and try again.");
  online = true;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

  expect(await theMap()).toHaveAccessibleDescription(/^281 passages from 4 files; the example question sits nearest to From the Earth to the Moon, passage 58/);
  // The legend has the titles too.
  for (const { title } of libraryFile.documents) expect(screen.getAllByText(title).length).toBeGreaterThan(0);
  expect(screen.getByText("On the map of the example’s passages")).toBeInTheDocument();
  expect(drawn.with!.question!.text).toBe(food.question);
  expect(marked()).toEqual(listed(food));

  // The next question has its plain list first, and is drawn on the same map without another request.
  rerender(thread(sleep, 1));
  expect(screen.queryByRole("application")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show the map" }));
  await waitFor(() => expect(drawn.with!.question!.text).toBe(sleep.question));
  expect(marked()).toEqual(listed(sleep));
  expect(requests).toEqual([libraryFile.vectors, libraryFile.vectors]);
}, 60_000);
