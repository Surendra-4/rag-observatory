import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  getActiveModel: vi.fn(),
  listInstalled: vi.fn(),
  listCatalog: vi.fn(),
  listOnlineModels: vi.fn(),
  selectModel: vi.fn(),
  setApiKey: vi.fn(),
  deleteModel: vi.fn(),
  deleteApiKey: vi.fn(),
  validateConnection: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...real,
    modelsApi: {
      listProviders: mocks.listProviders,
      getActiveModel: mocks.getActiveModel,
      listInstalled: mocks.listInstalled,
      listCatalog: mocks.listCatalog,
      listOnlineModels: mocks.listOnlineModels,
      selectModel: mocks.selectModel,
      setApiKey: mocks.setApiKey,
      deleteModel: mocks.deleteModel,
      installModel: real.modelsApi.installModel, // the only one here that asks the server
      deleteApiKey: mocks.deleteApiKey,
      validateConnection: mocks.validateConnection,
      getApiKeyStatus: vi.fn(),
    },
  };
});

import { ModelsTab } from "@/components/settings/ModelsTab";
import { ToastProvider } from "@/components/ui/Toast";
import { held } from "../unit/studyServer";

const PROVIDERS = {
  providers: [
    {
      name: "ollama", label: "Ollama (local)", location: "offline",
      requires_api_key: false, supports_chat: true, supports_streaming: true,
      supports_model_listing: true, supports_install: true, supports_embeddings: true,
      base_url_configurable: true, default_base_url: "http://localhost:11434",
      docs_url: null, notes: "Runs offline.", key_configured: false, key_hint: null,
    },
    {
      name: "openai", label: "OpenAI", location: "online",
      requires_api_key: true, supports_chat: true, supports_streaming: true,
      supports_model_listing: true, supports_install: false, supports_embeddings: true,
      base_url_configurable: true, default_base_url: "https://api.openai.com/v1",
      docs_url: null, notes: "", key_configured: false, key_hint: null,
    },
  ],
  request_id: "x",
};

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.listProviders.mockResolvedValue(PROVIDERS);
  mocks.getActiveModel.mockResolvedValue({
    provider: "ollama", model: "tinyllama", location: "offline", request_id: "x",
  });
  mocks.listInstalled.mockResolvedValue({
    provider: "ollama",
    models: [
      { id: "tinyllama", kind: "chat", supports_streaming: true, supports_tools: false,
        multilingual: false, installed: true, parameter_size: "1.1B", size_bytes: 600000000 },
    ],
    request_id: "x",
  });
  mocks.listCatalog.mockResolvedValue({
    provider: "ollama",
    models: [
      { id: "llama3.2:1b", kind: "chat", supports_streaming: true, supports_tools: false,
        multilingual: true, installed: false, description: "Fast small model",
        ram_estimate_bytes: 2000000000 },
    ],
    request_id: "x",
  });
  mocks.listOnlineModels.mockResolvedValue({
    provider: "openai",
    models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", kind: "chat", supports_streaming: true,
               supports_tools: true, multilingual: true, context_window: 1050000,
               description: "OpenAI's go-to model for everyday work." }],
    request_id: "x",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ModelsTab", () => {
  it("shows the active model and the local provider's installed models", async () => {
    render(<ModelsTab />);
    expect(await screen.findByRole("heading", { name: "tinyllama" })).toBeInTheDocument();
    // installed model visible (appears in both the active card and the list)
    expect((await screen.findAllByText("tinyllama")).length).toBeGreaterThan(0);
    // downloadable model visible
    expect(await screen.findByText("llama3.2:1b")).toBeInTheDocument();
  });

  it("says that no question goes elsewhere only while a model on this computer writes the answers", async () => {
    const { unmount } = render(<ModelsTab />);
    expect(await screen.findByText("Answers are written here, so no question or passage goes to a chat model elsewhere.")).toBeInTheDocument();
    unmount();
    mocks.getActiveModel.mockResolvedValue({ provider: "openai", model: "gpt-6.2-sol", location: "online", request_id: "x" });
    render(<ModelsTab />);
    fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "ollama" } });
    expect(await screen.findByText(/^If you use one of these, answers are written here/)).toBeInTheDocument();
    expect(screen.queryByText(/^Answers are written here/)).toBeNull();
  });

  it("does not say that a chosen model writes the answers when it cannot, and says why", async () => {
    const why = "No API key for OpenAI is saved. Enter one, or choose another model.";
    const chosen = { provider: "openai", model: "gpt-6.2-sol", location: "online", request_id: "x" };
    mocks.getActiveModel.mockResolvedValue({ ...chosen, cannot_answer: why });
    mocks.setApiKey.mockResolvedValue({ provider: "openai", configured: true, request_id: "x" });
    render(<ModelsTab />);
    const name = await screen.findByRole("heading", { name: "gpt-6.2-sol" });
    expect(name.parentElement).toHaveTextContent("gpt-6.2-solcannot answer now, so a question only brings up passages.");
    expect(screen.getByText(why)).toBeInTheDocument();
    expect(screen.queryByText(/^writes every answer/)).toBeNull();

    mocks.getActiveModel.mockResolvedValue({ ...chosen, cannot_answer: null });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "made-up" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText("writes every answer, through OpenAI.")).toBeInTheDocument();
    expect(screen.queryByText(why)).toBeNull();
  });

  it("keeps the name of a model whole, in its own place and inside a sentence", async () => {
    const problem = "The model saved here, llama-3.3-70b-versatile from Groq, is not in use. The file secrets.json cannot be read.";
    mocks.getActiveModel.mockResolvedValue({ provider: "ollama", model: "meta-llama/llama-4-scout-17b", location: "offline", problem, request_id: "x" });
    const { container } = render(<ModelsTab />);
    const name = await screen.findByRole("heading", { level: 2, name: /llama-4-scout/ });
    const parts = (element: Element) => [...element.querySelectorAll("span.inline-block")].map((part) => part.textContent);
    expect([name.textContent, parts(name)]).toEqual(["meta-llama/llama-4-scout-17b", ["meta-llama/", "llama-4-scout-17b"]]);
    const note = screen.getByText(/^The model saved here/);
    expect([note.textContent, parts(note)]).toEqual([problem, ["llama-3.3-70b-versatile"]]);
    // Nothing in this tab may break wherever the line ends: that cut “The chosen mo / del is not in use”.
    expect(container.querySelectorAll(".break-all")).toHaveLength(0);
  });

  it("activates a local model via selectModel", async () => {
    mocks.selectModel.mockResolvedValue({ provider: "ollama", model: "tinyllama", request_id: "x" });
    render(<ModelsTab />);
    const useBtn = await screen.findByRole("button", { name: /^Use / });
    fireEvent.click(useBtn);
    await waitFor(() =>
      expect(mocks.selectModel).toHaveBeenCalledWith({ provider: "ollama", model: "tinyllama" })
    );
  });

  it("switches to an online provider and shows the API-key field", async () => {
    render(<ModelsTab />);
    const select = await screen.findByLabelText("Provider");
    fireEvent.change(select, { target: { value: "openai" } });
    expect(await screen.findByLabelText("Model")).toBeInTheDocument();
    // Key not configured → password input present.
    expect(await screen.findByPlaceholderText("OpenAI API key")).toBeInTheDocument();
    // A model cannot be chosen before its key is saved: it could not answer anything.
    expect(await screen.findByRole("option", { name: "GPT-6.2 Sol" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use this model" })).toBeDisabled();
    expect(screen.getByText(/^Save the key first\./)).toBeInTheDocument();
  });

  it("lets a model be chosen once the key is saved, and says what it is", async () => {
    const { providers } = await mocks.listProviders();
    mocks.listProviders.mockResolvedValue({
      providers: providers.map((p: { name: string }) => (p.name === "openai" ? { ...p, key_configured: true, key_hint: "****abcd" } : p)),
      request_id: "x",
    });
    mocks.selectModel.mockResolvedValue({ provider: "openai", model: "gpt-6.2-sol", request_id: "x" });
    render(<ModelsTab />);
    fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "openai" } });
    expect(await screen.findByText("OpenAI's go-to model for everyday work.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
    await waitFor(() => expect(mocks.selectModel).toHaveBeenCalledWith({ provider: "openai", model: "gpt-6.2-sol" }));
  });

  it("asks for a provider when the active model can't run here", async () => {
    const { providers } = await mocks.listProviders();
    mocks.listProviders.mockResolvedValue({
      providers: providers.filter((p: { location: string }) => p.location === "online"), request_id: "x",
    });
    render(<ModelsTab />);
    expect(await screen.findByText("No chat model yet")).toBeInTheDocument();
    expect(screen.queryByText("tinyllama")).toBeNull();
  });

  it("does not take a chat model that could not be read for none", async () => {
    mocks.getActiveModel.mockRejectedValueOnce(new Error("The server is starting."));
    render(<ModelsTab />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is starting.");
    expect(screen.queryByText("No chat model yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "tinyllama" })).toBeInTheDocument();
  });

  it("does not take models that could not be listed for none installed", async () => {
    mocks.listInstalled.mockRejectedValueOnce(new Error("Ollama did not answer."));
    render(<ModelsTab />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/^The models could not be listed\. Is Ollama running\?Ollama did not answer\./);
    expect(screen.queryByText(/^None yet/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^Use / })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why a list is not the provider's own, or not all known, and keeps what there is to choose from", async () => {
    const problem = "This is the list this version came with, because the current one could not be fetched. OpenAI could not be reached.";
    const unknown = "Which of these are installed is not known. Ollama did not answer.";
    mocks.listCatalog.mockResolvedValue({ ...(await mocks.listCatalog()), problem: unknown });
    mocks.listOnlineModels.mockResolvedValue({ ...(await mocks.listOnlineModels()), problem });
    mocks.listProviders.mockResolvedValue({ ...PROVIDERS, providers: PROVIDERS.providers.map((one) => ({ ...one, key_configured: one.name === "openai" })) });
    render(<ModelsTab />);
    expect(await screen.findByText(unknown)).toBeInTheDocument();
    expect(screen.getByText("llama3.2:1b")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } });
    expect(await screen.findByText(problem)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "GPT-6.2 Sol" })).toBeInTheDocument();
  });

  it("does not say that no key is saved when the saved keys could not be read", async () => {
    const problem = "The file with the saved API keys of chat models, secrets.json, cannot be read.";
    mocks.listProviders.mockResolvedValue({ ...PROVIDERS, problem });
    render(<ModelsTab />);
    expect(await screen.findByText(problem)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /^Use / })).toBeInTheDocument(); // a local model needs no key
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } });
    expect(screen.getByText(/^It is not known whether a key for OpenAI is saved\./)).toBeInTheDocument();
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.queryByText(/^Save the key first\./)).toBeNull();
    expect(mocks.listOnlineModels).not.toHaveBeenCalled(); // the server refuses it
  });

  describe("when the chosen model is not in use", () => {
    const keys = "The file with the saved API keys of chat models, secrets.json, cannot be read.";
    const problem = `The model saved here, gpt-6.2-sol from OpenAI, is not in use. ${keys} Once that is put right, choose it again.`;

    it("says why, once, beside the model that answers in its place", async () => {
      mocks.listProviders.mockResolvedValue({ ...PROVIDERS, problem: keys });
      mocks.getActiveModel.mockResolvedValue({ provider: "ollama", model: "tinyllama", location: "offline", problem, request_id: "x" });
      render(<ModelsTab />);
      expect(await screen.findByRole("heading", { name: "tinyllama" })).toBeInTheDocument();
      expect(screen.getByText(/^The model saved here/)).toHaveTextContent(problem);
      expect(screen.queryByText(keys)).toBeNull();
    });

    it("does not say that none was chosen, where no other can answer", async () => {
      mocks.listProviders.mockResolvedValue({ ...PROVIDERS, providers: PROVIDERS.providers.filter(({ name }) => name === "openai") }); // as on a hosted server
      mocks.getActiveModel.mockResolvedValue({ provider: "ollama", model: "tinyllama", location: "offline", problem, request_id: "x" });
      render(<ModelsTab />);
      expect(await screen.findByRole("heading", { name: "The chosen model is not in use" })).toBeInTheDocument();
      expect(screen.getByText(/^The model saved here/)).toHaveTextContent(problem);
      expect(screen.queryByText(/No chat model yet|^Answers need one\./)).toBeNull();
    });
  });

  it("does not take a saved key that cannot be opened for one that was never entered", async () => {
    const withKey = (more: object) => mocks.listProviders.mockResolvedValue({ ...PROVIDERS, providers: PROVIDERS.providers.map((one) => (one.name === "openai" ? { ...one, ...more } : one)) });
    withKey({ key_unreadable: true });
    mocks.setApiKey.mockResolvedValue({ provider: "openai", configured: true, request_id: "x" });
    render(<ModelsTab />);
    fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "openai" } });
    expect(await screen.findByText("The saved key cannot be opened. Enter it again.")).toBeInTheDocument();
    withKey({ key_configured: true });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "typed-again" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText("API key saved")).toBeInTheDocument();
    expect(screen.queryByText("The saved key cannot be opened. Enter it again.")).toBeNull();
  });

  describe("when the model is set in the server's environment", () => {
    const FIXED = { provider: "openai", model: "gpt-6.2-sol", location: "online", fixed: true, request_id: "x" };
    const SET_BY = "Whoever runs this server has set the chat model and its key, so they cannot be changed here.";
    beforeEach(() => {
      mocks.getActiveModel.mockResolvedValue(FIXED);
      mocks.listProviders.mockResolvedValue({ ...PROVIDERS, providers: PROVIDERS.providers.map((one) => ({ ...one, key_configured: one.name === "openai" })) });
    });

    it("shows the provider and the model, says who set them, and offers nothing that the server would refuse", async () => {
      const { container } = render(<ModelsTab />);
      const name = await screen.findByRole("heading", { name: "gpt-6.2-sol" });
      expect(name.parentElement).toHaveTextContent("gpt-6.2-solwrites every answer, through OpenAI.");
      expect(screen.getByRole("heading", { name: "The chat model of this server" })).toBeInTheDocument();
      expect(screen.getByText(SET_BY)).toBeInTheDocument();
      expect([...container.querySelectorAll("dl > div")].map((fact) => fact.textContent)).toEqual([
        "ProviderOpenAIIt sees each question and the passages found for it.", "Modelgpt-6.2-sol",
      ]);
      expect(container.querySelectorAll("input, select, textarea, form")).toHaveLength(0);
      expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Test connection"]);
      expect(screen.queryByText(/API key saved|Change the chat model|Models on this computer/)).toBeNull();
      // Nor is there anything to list.
      expect([mocks.listOnlineModels, mocks.listInstalled, mocks.listCatalog].flatMap((asked) => asked.mock.calls)).toEqual([]);
    });

    it("lets the admin try whether the provider takes the key", async () => {
      mocks.validateConnection.mockResolvedValueOnce({ provider: "openai", ok: true, message: "Connected to OpenAI", request_id: "x" });
      render(<ModelsTab />);
      fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
      expect(await screen.findByRole("status")).toHaveTextContent("Connected to OpenAI");
      expect(mocks.validateConnection).toHaveBeenCalledWith("openai");
      mocks.validateConnection.mockRejectedValueOnce(new Error("The server is starting."));
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("The server is starting."));
    });

    it("says why it cannot answer, and nothing of saved keys that cannot be read, as none is used", async () => {
      const why = "OpenAI rejected the API key (HTTP 401). Whoever runs this server can put that right in its environment, where the chat model and its key are set.";
      const problem = "The saved API keys of chat models could not be read just now.";
      mocks.listProviders.mockResolvedValue({ ...PROVIDERS, problem });
      mocks.getActiveModel.mockResolvedValue({ ...FIXED, cannot_answer: why });
      render(<ModelsTab />);
      expect(await screen.findByText(why)).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "gpt-6.2-sol" }).parentElement).toHaveTextContent("cannot answer now");
      expect(screen.getByText(SET_BY)).toBeInTheDocument();
      expect(screen.queryByText(problem)).toBeNull();
    });

    it("is offered every field again once it is not", async () => {
      mocks.getActiveModel.mockResolvedValue({ ...FIXED, fixed: false });
      render(<ModelsTab />);
      expect(await screen.findByRole("heading", { name: "Change the chat model" })).toBeInTheDocument();
      expect(await screen.findByLabelText("Model")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Remove key" })).toBeInTheDocument();
      expect(screen.queryByText(SET_BY)).toBeNull();
    });
  });

  describe("while something is done", () => {
    const withKey = () => mocks.listProviders.mockResolvedValue({
      ...PROVIDERS, providers: PROVIDERS.providers.map((one) => (one.name === "openai" ? { ...one, key_configured: true, key_hint: "****abcd" } : one)),
    });

    it("shows which model is being deleted, and lets go of the button only when it is known how that went", async () => {
      const going = held<object>();
      mocks.deleteModel.mockReturnValue(going.promise.then(() => { throw new Error("Ollama did not answer."); }));
      render(<ModelsTab />);
      const button = await screen.findByRole("button", { name: /^Delete / });
      button.focus();
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: /^Delete model / }));
      expect(button).toHaveAttribute("aria-busy", "true");
      expect(button).toBeEnabled(); // turned off it would lose the focus
      expect(button).toHaveFocus();
      expect(screen.getByRole("button", { name: /^Use / })).toBeDisabled();
      expect(screen.getByRole("button", { name: /^Use / })).not.toHaveAttribute("aria-busy");

      going.give({});
      expect(await screen.findByRole("alert")).toHaveTextContent("Ollama did not answer.");
      expect(button).not.toHaveAttribute("aria-busy");
      expect(button).toHaveFocus();
      expect(screen.getByRole("button", { name: /^Use / })).toBeEnabled();
      expect(mocks.deleteModel).toHaveBeenCalledTimes(1);
    });

    it("shows that the key is being removed", async () => {
      withKey();
      mocks.deleteApiKey.mockReturnValue(new Promise(() => {}));
      render(<ModelsTab />);
      fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "openai" } });
      fireEvent.click(await screen.findByRole("button", { name: "Remove key" }));
      const question = within(screen.getByRole("group", { name: "Remove the key? Answers through OpenAI stop for everyone." }));
      expect(question.getByRole("button", { name: "Keep it" })).toHaveFocus();
      expect(mocks.deleteApiKey).not.toHaveBeenCalled();
      fireEvent.click(question.getByRole("button", { name: "Remove key" }));
      expect(question.getByRole("button", { name: "Remove key" })).toHaveAttribute("aria-busy", "true");
      expect(screen.getByRole("button", { name: "Test connection" })).toBeDisabled();
    });

    it("keeps the key when asked to, and says why it could not be removed", async () => {
      withKey();
      mocks.deleteApiKey.mockRejectedValue(new Error("The key file is locked."));
      render(<ModelsTab />);
      fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "openai" } });
      const start = async () => fireEvent.click(await screen.findByRole("button", { name: "Remove key" }));
      await start();
      fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
      expect(screen.getByRole("button", { name: "Remove key" })).toHaveFocus();
      expect(mocks.deleteApiKey).not.toHaveBeenCalled();
      await start();
      fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("The key file is locked.");
      expect(screen.getByRole("group")).toBeInTheDocument();
    });
  });

  describe("installing a model", () => {
    const event = (name: string, data: object) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    const HALFWAY = event("progress", { percent: 50, status: "pulling" });
    /** The server sends these events, with status 200 whatever they say, and closes the connection. */
    const install = async (...events: string[]) => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(events.join(""), { headers: { "Content-Type": "text/event-stream" } })));
      render(<ToastProvider><ModelsTab /></ToastProvider>);
      fireEvent.click(await screen.findByRole("button", { name: /^Install / }));
    };

    it("is said to be done once the server says so, and the list is read again", async () => {
      await install(HALFWAY, event("done", { name: "llama3.2:1b" }));
      expect(await screen.findByText("Installed llama3.2:1b")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      await waitFor(() => expect(mocks.listInstalled).toHaveBeenCalledTimes(2));
    });

    it.each([
      ["the server says why it failed", [HALFWAY, event("error", { message: "There is no room left on the disk." })], "llama3.2:1b was not installed. There is no room left on the disk."],
      ["the connection breaks off on the way", [HALFWAY], "The connection broke off before llama3.2:1b was installed."],
    ])("is not said to be done when %s", async (_, events, said) => {
      await install(...events);
      expect(await screen.findByRole("alert")).toHaveTextContent(said);
      expect(screen.queryByText("Installed llama3.2:1b")).toBeNull();
      expect(screen.getByRole("button", { name: /^Install / })).toBeEnabled();
    });
  });
});
