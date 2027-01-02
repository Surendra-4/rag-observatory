"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { TrashIcon } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { useToast } from "@/components/ui/Toast";
import { asError } from "@/lib/utils/asError";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Select } from "@/components/ui/Select";
import { Panel } from "@/components/ui/Page";
import { modelsApi } from "@/lib/api";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import type { ActiveModelResponse, ModelListResponse, ProviderCapabilities, ProviderModel } from "@/lib/api/types";
import { formatBytes } from "@/lib/utils/format";
import { StateLine } from "./ChatModelState";
import { Fact, FieldLine, hintId, Line, LINES } from "./Lines";

/** The models of a provider, and why the list is not its own or not all known, if so. */
type Listed = Pick<ModelListResponse, "models" | "problem">;

/**
 * Pick a local Ollama model, or an online one through a provider key. Keys are never sent back to the browser.
 * One that is set in the server's environment is only shown: the server would refuse to change it.
 * `onChanged` is called once the model or a key has changed.
 */
export function ModelsTab({ onChanged }: { onChanged?: () => void }) {
  const [providers, setProviders] = React.useState<ProviderCapabilities[] | null>(null);
  /** Why it is not known which keys are saved, if it is not. */
  const [keysUnread, setKeysUnread] = React.useState<string | null>(null);
  /** Why the model somebody chose does not answer, if it does not. */
  const [notInUse, setNotInUse] = React.useState<string | null>(null);
  /** The one that is asked. It may still not be able to answer: `cannot_answer` says why. */
  const [active, setActive] = React.useState<ActiveModelResponse | null>(null);
  /** The one that is open: at first that of the model in use, and then whichever somebody chose. */
  const [providerName, setProviderName] = React.useState<string | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, a] = await Promise.all([modelsApi.listProviders(), modelsApi.getActiveModel()]);
      setProviders(p.providers);
      setKeysUnread(p.problem ?? null);
      setNotInUse(a.problem ?? null);
      // A hosted backend starts on Ollama, which it can't run or list.
      const usable = p.providers.some((x) => x.name === a.provider) ? a : null;
      setActive(usable);
      setProviderName((open) => open ?? usable?.provider ?? p.providers[0]?.name ?? null);
    } catch (e) {
      setError(asError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (!providers) return loading ? <Waiting label="Loading providers" /> : <ErrorBox title="The providers did not load" error={error} onRetry={load} />;

  const changed = () => {
    void load();
    onChanged?.();
  };
  const current = providers.find((p) => p.name === providerName) ?? null;
  const cannotAnswer = active?.cannot_answer;
  /** Set in the server's environment. Whether the saved keys can be read does not matter then, as none is used. */
  const fixed = active?.fixed ?? false;
  const labelOf = (name: string) => providers.find((p) => p.name === name)?.label ?? name;

  return (
    <div>
      {active && cannotAnswer ? <StateLine title state="stopped" name={<Names text={active.model} />}>cannot answer now, so a question only brings up passages.</StateLine>
        : active ? <StateLine title state="answers" name={<Names text={active.model} />}>writes every answer, through {labelOf(active.provider)}.</StateLine>
        : notInUse ? <StateLine title state="stopped" name="The chosen model is not in use">No answer can be written until that is put right.</StateLine>
        : <StateLine title state="none" name="No chat model yet">Answers need one. Choose a provider, add its key, then pick a model.</StateLine>}
      <ErrorBox title="What stands here could not be updated" error={error} onRetry={load} className="mt-4" />
      {/* Where unread keys are why the model is not in use, the first says that too. */}
      {(notInUse || (keysUnread && !fixed)) && <Note tone="warning" className="mt-4"><Names text={notInUse ?? keysUnread ?? ""} /></Note>}
      {cannotAnswer && cannotAnswer !== keysUnread && <Note tone="warning" className="mt-4"><Names text={cannotAnswer} /></Note>}
      <div className="mt-6 space-y-6">
        {active && fixed ? <FixedModel active={active} label={labelOf(active.provider)} /> : (
          <Panel title={active ? "Change the chat model" : "Choose a chat model"}>
            <div className={LINES}>
              <FieldLine label="Provider" htmlFor="provider" hint={current?.location === "offline" ? current.notes : current && `${current.label} sees each question and the passages found for it.`}>
                <Select
                  id="provider" value={providerName ?? undefined} onChange={(e) => setProviderName(e.target.value)} aria-describedby={hintId("provider")}
                  options={providers.map((p) => ({ value: p.name, label: p.location === "offline" ? p.label : `${p.label} (online)` }))}
                />
              </FieldLine>
              {current && current.location !== "offline" && (keysUnread ? (
                // Nothing of an online provider works without its key: the server refuses to list its models, and to save another.
                <p className="py-4 text-fg-muted">It is not known whether a key for {current.label} is saved. Its key and model can be changed here once the saved keys can be read.</p>
              ) : (
                <OnlineModels key={current.name} provider={current} onActivated={changed} onKeyChange={changed} />
              ))}
            </div>
          </Panel>
        )}
        {!fixed && current?.location === "offline" && <OfflineModels key={current.name} provider={current} inUse={active?.provider === current.name} onActivated={changed} />}
      </div>
    </div>
  );
}

/** The model that is set in the server's environment, and nothing to change it with. Whether its provider takes the key can still be tried. */
function FixedModel({ active, label }: { active: ActiveModelResponse; label: string }) {
  const [testing, setTesting] = React.useState(false);
  const [result, setResult] = React.useState<string | null>(null);
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      setResult((await modelsApi.validateConnection(active.provider)).message);
    } catch (e) {
      setResult(asError(e).message);
    } finally {
      setTesting(false);
    }
  };
  return (
    <Panel
      title="The chat model of this server"
      description="Whoever runs this server has set the chat model and its key, so they cannot be changed here."
      actions={<Button size="sm" variant="secondary" loading={testing} onClick={test}>Test connection</Button>}
    >
      <dl className={LINES}>
        <Fact name="Provider" value={label} note="It sees each question and the passages found for it." />
        <Fact name="Model" value={<Names text={active.model} />} />
      </dl>
      {result && <p role="status" className="pt-3 text-sm">{result}</p>}
    </Panel>
  );
}

/** The name of a model, cut after each "/": “meta-llama/” and “llama-4-scout-17b-16e-instruct”. */
const partsOf = (name: string): string[] => name.split(/(?<=\/)/);

/**
 * Words with the names of models in them. A name such as “llama-3.3-70b-versatile” goes to the next line whole where it
 * has no room on this one, though a browser would break it at a hyphen. One that is longer than a line breaks after its
 * first part (“meta-llama/”) before it breaks anywhere else.
 */
function Names({ text }: { text: string }) {
  const isName = (word: string) => /\d/.test(word) && /[-/:]/.test(word);
  return <>{text.split(/(\s+)/).map((word, i) => (isName(word) ? partsOf(word).map((part, p) => <span key={`${i}-${p}`} className="inline-block max-w-full break-words">{part}</span>) : word))}</>;
}

// --------------------------------------------------------------------------- //
// Offline (Ollama)
// --------------------------------------------------------------------------- //

function OfflineModels({
  provider,
  inUse,
  onActivated,
}: {
  provider: ProviderCapabilities;
  /** Whether one of its models writes the answers now. */
  inUse: boolean;
  onActivated: () => void;
}) {
  const toast = useToast();
  /** Null until they are known. */
  const [installed, setInstalled] = React.useState<ProviderModel[] | null>(null);
  const [catalog, setCatalog] = React.useState<Listed>({ models: [] });
  /** Why the lists are not here. */
  const [unlisted, setUnlisted] = React.useState<Error | null>(null);
  /** What could not be done, and to which model. */
  const [failed, setFailed] = React.useState<{ model: string; error: Error } | null>(null);
  /** What is being done, and to which model. Nothing else can be pressed until it is done. */
  const [doing, setDoing] = React.useState<{ what: "use" | "delete"; model: string } | null>(null);
  const [installName, setInstallName] = React.useState<string | null>(null);
  const [installPct, setInstallPct] = React.useState(0);
  const [installMsg, setInstallMsg] = React.useState("");

  const load = React.useCallback(async () => {
    setUnlisted(null);
    try {
      const [inst, cat] = await Promise.all([modelsApi.listInstalled(provider.name), modelsApi.listCatalog(provider.name)]);
      setInstalled(inst.models);
      setCatalog(cat);
    } catch (e) {
      setInstalled(null);
      setUnlisted(asError(e));
    }
  }, [provider.name]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const install = async (name: string) => {
    setInstallName(name);
    setInstallPct(0);
    setInstallMsg("Starting…");
    setFailed(null);
    let last = "";
    try {
      await modelsApi.installModel(name, provider.name, (event, data) => {
        last = event;
        if (event === "progress") {
          if (typeof data.percent === "number") setInstallPct(data.percent);
          if (typeof data.status === "string") setInstallMsg(data.status);
        } else if (event === "error") {
          throw new Error(`${name} was not installed. ${String(data.message ?? "The server did not say why.")}`);
        }
      });
      if (last !== "done") throw new Error(`The connection broke off before ${name} was installed.`);
      toast(`Installed ${name}`);
      await load();
    } catch (e) {
      setFailed({ model: name, error: asError(e) });
    } finally {
      setInstallName(null);
    }
  };

  const remove = async (name: string) => {
    setDoing({ what: "delete", model: name });
    setFailed(null);
    try {
      await modelsApi.deleteModel(name, provider.name);
      toast(`Deleted ${name}`);
      await load();
    } catch (e) {
      setFailed({ model: name, error: asError(e) });
    } finally {
      setDoing(null);
    }
  };

  const activate = async (name: string) => {
    setDoing({ what: "use", model: name });
    setFailed(null);
    try {
      await modelsApi.selectModel({ provider: provider.name, model: name });
      toast(`Now answering with ${name}`);
      onActivated();
    } catch (e) {
      setFailed({ model: name, error: asError(e) });
    } finally {
      setDoing(null);
    }
  };

  const downloadable = catalog.models.filter((m) => !m.installed && !installed?.some(({ id }) => id === m.id));

  const wentWrong = (model: string) => failed?.model === model && <ErrorBox error={failed.error} className="mb-2 mt-1" />;

  return (
    <Panel
      title="Models on this computer"
      description={inUse ? "Answers are written here, so no question or passage goes to a chat model elsewhere." : "If you use one of these, answers are written here, and no question or passage goes to a chat model elsewhere."}
    >
      {!installed ? (
        unlisted ? <ErrorBox title="The models could not be listed. Is Ollama running?" error={unlisted} onRetry={load} /> : <Waiting label="Loading the models" />
      ) : (
        <div className="space-y-8">
          <div>
            <h3 className="mb-2 font-semibold">Installed</h3>
            {installed.length === 0 ? (
              <p className="text-fg-muted">None yet. Install one from the list below.</p>
            ) : (
              <ul className={LINES}>
                {installed.map((m) => (
                  <ModelLine
                    key={m.id} model={m} under={wentWrong(m.id)}
                    detail={[m.kind !== "chat" && m.kind, m.parameter_size, m.quantization, m.size_bytes != null && formatBytes(m.size_bytes)]}
                  >
                    <Button size="sm" variant="secondary" disabled={!!doing} loading={doing?.what === "use" && doing.model === m.id} aria-label={`Use ${m.id}`} onClick={() => activate(m.id)}>Use</Button>
                    <ConfirmButton disabled={!!doing} loading={doing?.what === "delete" && doing.model === m.id} confirm="Delete model" about={m.id} onConfirm={() => remove(m.id)}>Delete</ConfirmButton>
                  </ModelLine>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-2 font-semibold">Ready to install</h3>
            {catalog.problem && <Note tone="warning" className="mb-3">{catalog.problem}</Note>}
            <ul className={LINES}>
              {downloadable.map((m) => (
                <ModelLine
                  key={m.id} model={m} detail={[m.description, m.ram_estimate_bytes != null && `needs about ${formatBytes(m.ram_estimate_bytes)} of memory`]}
                  under={installName === m.id ? <div className="pb-3 pt-1"><ProgressBar value={installPct} label={`Installing ${installName}: ${installMsg}`} /></div> : wentWrong(m.id)}
                >
                  <Button size="sm" variant="secondary" disabled={!!installName} loading={installName === m.id} aria-label={`Install ${m.id}`} onClick={() => install(m.id)}>Install</Button>
                </ModelLine>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Panel>
  );
}

/** A model by its name, with what there is to know of it, and what can be done with it. `under` tells how that goes. */
function ModelLine({ model, detail, under, children }: { model: ProviderModel; detail: Array<string | false | null | undefined>; under?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Line
      as="li" wraps control={<div className="flex gap-2">{children}</div>}
      name={
        <>
          <p className="break-words font-semibold"><Names text={model.id} /></p>
          <p className="text-sm text-fg-muted">{[...detail, model.multilingual && "many languages"].filter(Boolean).join(", ")}</p>
        </>
      }
    >
      {under}
    </Line>
  );
}

// --------------------------------------------------------------------------- //
// Online (API providers)
// --------------------------------------------------------------------------- //

function OnlineModels({
  provider,
  onActivated,
  onKeyChange,
}: {
  provider: ProviderCapabilities;
  onActivated: () => void;
  onKeyChange: () => void;
}) {
  const toast = useToast();
  const [apiKey, setApiKey] = React.useState("");
  const [{ models, problem }, setListed] = React.useState<Listed>({ models: [] });
  const [selected, setSelected] = React.useState<string>("");
  /** What went wrong, told on the line it is about. */
  const [failed, setFailed] = React.useState<{ at: "key" | "model"; error: Error } | null>(null);
  /** Which button is at work. No other can be pressed until it is done. */
  const [doing, setDoing] = React.useState<"save" | "remove" | "test" | "use" | null>(null);
  const [validateMsg, setValidateMsg] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const remove = React.useRef<HTMLButtonElement>(null);
  const keep = React.useRef<HTMLButtonElement>(null);
  useFocusFollows(removing, keep, remove);

  const loadModels = React.useCallback(async () => {
    try {
      const res = await modelsApi.listOnlineModels(provider.name);
      setListed(res);
      if (res.models.length && !selected) setSelected(res.models[0].id);
    } catch (e) {
      setFailed({ at: "model", error: asError(e) });
    }
  }, [provider.name, selected]);

  React.useEffect(() => {
    void loadModels();
  }, [provider.name]);

  const saveKey = async () => {
    if (!apiKey) return;
    setDoing("save");
    setFailed(null);
    try {
      await modelsApi.setApiKey(provider.name, apiKey);
      setApiKey("");
      toast("Key saved");
      onKeyChange();
      await loadModels();
    } catch (e) {
      setFailed({ at: "key", error: asError(e) });
    } finally {
      setDoing(null);
    }
  };

  const removeKey = async () => {
    setDoing("remove");
    setFailed(null);
    try {
      await modelsApi.deleteApiKey(provider.name);
      toast("Key removed");
      setRemoving(false);
      onKeyChange();
    } catch (e) {
      setFailed({ at: "key", error: asError(e) });
    } finally {
      setDoing(null);
    }
  };

  const validate = async () => {
    setDoing("test");
    setValidateMsg(null);
    try {
      const res = await modelsApi.validateConnection(provider.name);
      setValidateMsg(res.message);
    } catch (e) {
      setValidateMsg((e as Error).message);
    } finally {
      setDoing(null);
    }
  };

  const activate = async () => {
    if (!selected) return;
    setDoing("use");
    setFailed(null);
    try {
      await modelsApi.selectModel({ provider: provider.name, model: selected });
      toast(`Now answering with ${selected}`);
      onActivated();
    } catch (e) {
      setFailed({ at: "model", error: asError(e) });
    } finally {
      setDoing(null);
    }
  };

  const wentWrong = (at: "key" | "model") => failed?.at === at && <ErrorBox error={failed.error} className="mb-2 mt-3" />;

  return (
    <>
      {provider.key_configured ? (
        <Line
          wraps name={<><span className="font-semibold">API key saved</span> <span className="ms-1 text-fg-muted">{provider.key_hint}</span></>}
          control={
            <>
              <Button size="sm" variant="secondary" disabled={!!doing} loading={doing === "test"} onClick={validate}>Test connection</Button>
              {!removing && <Button ref={remove} size="sm" variant="warn" disabled={!!doing} onClick={() => setRemoving(true)}>Remove key</Button>}
            </>
          }
        >
          {removing && (
            <div role="group" aria-labelledby="remove-key-question" className="flex flex-wrap items-center gap-2 pb-2 pt-1">
              <p id="remove-key-question" className="me-auto font-semibold">Remove the key? Answers through {provider.label} stop for everyone.</p>
              <Button size="sm" variant="danger" disabled={!!doing} loading={doing === "remove"} onClick={removeKey}><TrashIcon />Remove key</Button>
              <Button ref={keep} size="sm" variant="secondary" disabled={!!doing} onClick={() => setRemoving(false)}>Keep it</Button>
            </div>
          )}
          {validateMsg && <p role="status" className="pb-2 text-end text-sm">{validateMsg}</p>}
          {wentWrong("key")}
        </Line>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void saveKey(); }}>
          <FieldLine label="API key" htmlFor="api-key" hint="Kept encrypted on the server.">
            {provider.key_unreadable && <Note tone="warning" className="mb-3">The saved key cannot be opened. Enter it again.</Note>}
            <div className="flex gap-2">
              <Input id="api-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={`${provider.label} API key`} autoComplete="off" aria-describedby={hintId("api-key")} />
              <Button type="submit" disabled={!!doing || !apiKey} loading={doing === "save"}>Save key</Button>
            </div>
            {wentWrong("key")}
          </FieldLine>
        </form>
      )}
      <FieldLine
        label="Model" htmlFor="online-model"
        hint={provider.key_configured ? models.find((m) => m.id === selected)?.description : "Save the key first. Then every model your key can use is listed here."}
      >
        <div className="flex flex-wrap gap-2">
          <div className="min-w-[13rem] flex-1">
            <Select id="online-model" value={selected} onChange={(e) => setSelected(e.target.value)} options={models.map((m) => ({ value: m.id, label: m.label ?? m.id }))} aria-describedby={hintId("online-model")} />
          </div>
          {/* Without a key the choice could not answer anything, so it cannot be made yet, and saving the key is what the page is for. */}
          <Button variant={provider.key_configured ? "primary" : "secondary"} disabled={!!doing || !selected || !provider.key_configured} loading={doing === "use"} onClick={activate}>Use this model</Button>
        </div>
        {/* It is about what the key could list. Without one there is nothing to go wrong. */}
        {provider.key_configured && problem && <Note tone="warning" className="mt-3"><Names text={problem} /></Note>}
        {wentWrong("model")}
      </FieldLine>
    </>
  );
}
