"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { Field, Input } from "@/components/ui/Input";
import { Waiting } from "@/components/ui/Section";
import { Panel } from "@/components/ui/Page";
import { useToast } from "@/components/ui/Toast";
import { CheckIcon, SparkIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Select } from "@/components/ui/Select";
import { modelsApi } from "@/lib/api";
import type {
  ActiveModelResponse,
  ProviderCapabilities,
  ProviderModel,
} from "@/lib/api/types";
import { formatBytes } from "@/lib/utils/format";

/** Pick a local Ollama model, or an online one through a provider key. Keys are never sent back to the browser. */
export function ModelsTab() {
  const [providers, setProviders] = React.useState<ProviderCapabilities[] | null>(null);
  const [active, setActive] = React.useState<ActiveModelResponse | null>(null);
  const [providerName, setProviderName] = React.useState<string>("ollama");
  const [error, setError] = React.useState<Error | null>(null);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, a] = await Promise.all([
        modelsApi.listProviders(),
        modelsApi.getActiveModel().catch(() => null),
      ]);
      setProviders(p.providers);
      // A hosted backend starts on Ollama, which it can't run or list.
      const usable = a && p.providers.some((x) => x.name === a.provider) ? a : null;
      setActive(usable);
      setProviderName(usable?.provider ?? p.providers[0]?.name ?? "");
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (loading && !providers) return <Waiting label="Loading providers" />;

  const current = providers?.find((p) => p.name === providerName) ?? null;

  return (
    <div className="space-y-6">
      <ErrorBox error={error} onRetry={load} />
      <Panel>
        <div className="flex flex-wrap items-center gap-4">
          <span aria-hidden="true" className={cn("grid h-12 w-12 shrink-0 place-items-center rounded-full text-xl", active ? "bg-[#1E9E6A]/15 text-[#167A52] dark:text-[#6FD3A8]" : "bg-accent-soft text-accent-text")}>
            {active ? <CheckIcon /> : <SparkIcon />}
          </span>
          <div className="min-w-0">
            <h2 className="break-all text-2xl font-extrabold tracking-[-0.02em]">{active ? active.model : "No chat model yet"}</h2>
            <p className="text-fg-muted">
              {active ? `Writes every answer, through ${providers?.find((p) => p.name === active.provider)?.label ?? active.provider}.` : "Answers need one. Choose a provider, add its key, then pick a model."}
            </p>
          </div>
        </div>
      </Panel>
      <Panel title="Provider" description={current?.location === "offline" ? current.notes : current && `${current.label} sees each question and the passages found for it.`}>
        <Field label="Provider" htmlFor="provider" className="max-w-md">
          <Select id="provider" value={providerName} onChange={(e) => setProviderName(e.target.value)} options={(providers ?? []).map((p) => ({ value: p.name, label: p.location === "offline" ? `${p.label}` : `${p.label} (online)` }))} />
        </Field>
      </Panel>
      {current?.location === "offline" ? (
        <OfflineModels key={current.name} provider={current} onActivated={load} />
      ) : current ? (
        <OnlineModels key={current.name} provider={current} onActivated={load} onKeyChange={load} />
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Offline (Ollama)
// --------------------------------------------------------------------------- //

function OfflineModels({
  provider,
  onActivated,
}: {
  provider: ProviderCapabilities;
  onActivated: () => void;
}) {
  const toast = useToast();
  const [installed, setInstalled] = React.useState<ProviderModel[]>([]);
  const [catalog, setCatalog] = React.useState<ProviderModel[]>([]);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [installName, setInstallName] = React.useState<string | null>(null);
  const [installPct, setInstallPct] = React.useState(0);
  const [installMsg, setInstallMsg] = React.useState("");

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const [inst, cat] = await Promise.all([
        modelsApi.listInstalled(provider.name).catch(() => ({ models: [] as ProviderModel[] })),
        modelsApi.listCatalog(provider.name).catch(() => ({ models: [] as ProviderModel[] })),
      ]);
      setInstalled(inst.models);
      setCatalog(cat.models);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  }, [provider.name]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const install = async (name: string) => {
    setInstallName(name);
    setInstallPct(0);
    setInstallMsg("Starting…");
    setError(null);
    try {
      await modelsApi.installModel(name, (event, data) => {
        if (event === "progress") {
          if (typeof data.percent === "number") setInstallPct(data.percent);
          if (typeof data.status === "string") setInstallMsg(data.status);
        } else if (event === "error") {
          setError(new Error(String(data.message ?? "install failed")));
        }
      }, { provider: provider.name });
      toast(`Installed ${name}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setInstallName(null);
    }
  };

  const remove = async (name: string) => {
    setBusy(true);
    try {
      await modelsApi.deleteModel(name, provider.name);
      toast(`Deleted ${name}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  const activate = async (name: string) => {
    setBusy(true);
    try {
      await modelsApi.selectModel({ provider: provider.name, model: name });
      toast(`Now answering with ${name}`);
      onActivated();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  const installedIds = new Set(installed.map((m) => m.id));
  const downloadable = catalog.filter((m) => !installedIds.has(m.id) && !m.installed);

  return (
    <Panel title="Models on this computer" description="Answers are written here, so nothing leaves the machine.">
      <div className="space-y-8">
        <ErrorBox error={error} />
        {installName && <ProgressBar value={installPct} label={`Installing ${installName}: ${installMsg}`} />}

        <div>
          <h3 className="font-semibold">Installed</h3>
          {installed.length === 0 ? (
            <p className="mt-1 text-fg-muted">None yet. Install one from the list below.</p>
          ) : (
            <ul className="divide-y divide-border">
              {installed.map((m) => (
                <ModelRow
                  key={m.id} model={m}
                  detail={[m.kind !== "chat" && m.kind, m.parameter_size, m.quantization, m.size_bytes != null && formatBytes(m.size_bytes)]}
                >
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => activate(m.id)}>Use</Button>
                  <ConfirmButton disabled={busy} confirm="Really delete" onConfirm={() => remove(m.id)}>Delete</ConfirmButton>
                </ModelRow>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h3 className="font-semibold">Ready to install</h3>
          <ul className="divide-y divide-border">
            {downloadable.map((m) => (
              <ModelRow key={m.id} model={m} detail={[m.description, m.ram_estimate_bytes != null && `needs about ${formatBytes(m.ram_estimate_bytes)} of memory`]}>
                <Button size="sm" variant="secondary" disabled={!!installName} loading={installName === m.id} onClick={() => install(m.id)}>Install</Button>
              </ModelRow>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  );
}

function ModelRow({ model, detail, children }: { model: ProviderModel; detail: Array<string | false | null | undefined>; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="break-all font-semibold">{model.id}</p>
        <p className="text-sm text-fg-muted">{[...detail, model.multilingual && "many languages"].filter(Boolean).join(", ")}</p>
      </div>
      <div className="flex gap-2">{children}</div>
    </li>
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
  const [models, setModels] = React.useState<ProviderModel[]>([]);
  const [selected, setSelected] = React.useState<string>("");
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [validateMsg, setValidateMsg] = React.useState<string | null>(null);

  const loadModels = React.useCallback(async () => {
    try {
      const res = await modelsApi.listOnlineModels(provider.name);
      setModels(res.models);
      if (res.models.length && !selected) setSelected(res.models[0].id);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  }, [provider.name, selected]);

  React.useEffect(() => {
    void loadModels();
  }, [provider.name]);

  const saveKey = async () => {
    if (!apiKey) return;
    setBusy(true);
    setError(null);
    try {
      await modelsApi.setApiKey(provider.name, apiKey);
      setApiKey("");
      toast("Key saved");
      onKeyChange();
      await loadModels();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    setBusy(true);
    try {
      await modelsApi.deleteApiKey(provider.name);
      toast("Key removed");
      onKeyChange();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  const validate = async () => {
    setBusy(true);
    setValidateMsg(null);
    try {
      const res = await modelsApi.validateConnection(provider.name);
      setValidateMsg(res.message);
    } catch (e) {
      setValidateMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const activate = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await modelsApi.selectModel({ provider: provider.name, model: selected });
      toast(`Now answering with ${selected}`);
      onActivated();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title={`${provider.label} key and model`}>
      <div className="space-y-6">
        <ErrorBox error={error} />
        {provider.key_configured ? (
          <div>
            <p><span className="font-semibold">API key saved</span> <span className="text-fg-muted">{provider.key_hint}</span></p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" disabled={busy} onClick={validate}>Test connection</Button>
              <ConfirmButton disabled={busy} confirm="Really remove" onConfirm={removeKey}>Remove key</ConfirmButton>
            </div>
            {validateMsg && <p role="status" className="mt-2">{validateMsg}</p>}
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void saveKey(); }}>
            <Field label="API key" htmlFor="api-key" hint="Kept encrypted on the server.">
              <div className="flex gap-2">
                <Input id="api-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={`${provider.label} API key`} autoComplete="off" />
                <Button type="submit" disabled={busy || !apiKey}>Save key</Button>
              </div>
            </Field>
          </form>
        )}
        <Field
          label="Model" htmlFor="online-model"
          hint={provider.key_configured ? models.find((m) => m.id === selected)?.description : "Save the key first. Then every model your key can use is listed here."}
        >
          <div className="flex gap-2">
            <Select id="online-model" value={selected} onChange={(e) => setSelected(e.target.value)} options={models.map((m) => ({ value: m.id, label: m.label ?? m.id }))} />
            {/* Without a key the choice could not answer anything, so it cannot be made yet. */}
            <Button disabled={busy || !selected || !provider.key_configured} onClick={activate}>Use this model</Button>
          </div>
        </Field>
      </div>
    </Panel>
  );
}
