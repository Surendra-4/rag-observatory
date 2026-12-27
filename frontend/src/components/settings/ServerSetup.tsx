"use client";

import * as React from "react";
import { rewordingsAdd } from "@/components/learn/ServerFacts";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Panel } from "@/components/ui/Page";
import { Waiting } from "@/components/ui/Section";
import { Term } from "@/components/ui/Term";
import type { SetupStep, StudySetup } from "@/lib/api/study";
import { useSetup } from "@/lib/hooks/useSetup";
import type { GlossaryId } from "@/lib/learn/glossary";
import { termOf } from "@/lib/learn/terms";
import { formatBytes, formatNumber, plural } from "@/lib/utils/format";
import { Fact, LINES } from "./Lines";

interface Change {
  /** Opens the settings that change what a group shows. Only the admin has any. */
  onChange?: (tab: "models" | "retrieval") => void;
}

/** Its groups, in the order they are in. */
export const GROUPS = [
  { id: "adding", title: "Adding a file" },
  { id: "searching", title: "Searching" },
  { id: "answering", title: "Answering" },
  { id: "limits", title: "Limits" },
  { id: "server", title: "This server" },
] as const;

/** Nobody changes these on a page, the admin included. */
const FIXED = "Set where the server is started.";

/**
 * How this server is set up, for everyone who is signed in: what it does with a file and then with
 * a question, by plain name and usual term, and what it leaves out, with the reason it gives.
 * Each group says who can change it, unless there is a button for that: no page changes what is fixed at the start.
 */
export function ServerSetup({ onChange }: Change) {
  const { setup, error, reload } = useSetup();
  return (
    <div className="space-y-6">
      <ErrorBox title="How this server is set up did not load" error={error} onRetry={reload} />
      {setup ? <Groups setup={setup} onChange={onChange} /> : !error && <Waiting label="Loading how this server is set up" />}
    </div>
  );
}

function Groups({ setup, onChange }: Change & { setup: StudySetup }) {
  const { hosted, cut, embedding, search, chat_model: chat, limits } = setup;
  const left = (step: SetupStep) => setup.left_out.find((one) => one.step === step);
  const adds = rewordingsAdd(search.question_rewriting.methods);
  const notInUse = left("answer")?.reason === "chat_model_not_in_use";
  return (
    <>
      <Group id="adding" description={FIXED}>
        <Row term="chunk-size" value={plural(cut.chunk_size, "character")} />
        <Row term="overlap" value={plural(cut.overlap, "character")} />
        <Row term="embedding-model" value={embedding.model} />
        <Row term="dimension" value={formatNumber(embedding.dimension)} />
        <Row term="normalized" value={embedding.normalized ? "Yes" : "No"} />
        <Step term="ocr" left={left("text_in_pictures")} />
      </Group>

      <Group id="searching" description={!onChange && "The admin can change these."} actions={onChange && <Button size="sm" variant="secondary" onClick={() => onChange("retrieval")}>Change the search</Button>}>
        <Step term="query-expansion" left={left("question_rewriting")} on={adds && `It adds ${adds}.`} off={adds && `It would add ${adds}.`} />
        <Row term="candidates" value={`${formatNumber(search.passages_fetched)} from each search`} note="More if you ask for more." />
        <Row term="rrf-k" value={formatNumber(search.merge_constant)} />
        <Step
          term="reranker" left={left("second_reading")}
          on={<>It uses <Whole>{search.second_reading.model}.</Whole></>} off={<>It would use <Whole>{search.second_reading.model}.</Whole></>}
        />
      </Group>

      <Group id="answering" description={chat?.fixed ? "The chat model is set where the server is started." : !onChange && "The admin chooses the chat model."} actions={onChange && !chat?.fixed && <Button size="sm" variant="secondary" onClick={() => onChange("models")}>{chat || notInUse ? "Change the chat model" : "Choose a chat model"}</Button>}>
        {/* One that is chosen may still not be able to answer: the server says why. */}
        <Row term="chat-model" value={chat ? chat.model : notInUse ? "Not in use" : "None"} note={<>{chat && `Through ${chat.provider_label}.`} {left("answer")?.why}</>} />
        <Row term="query-rewriting" value={search.question_rewriting.follow_ups ? "On" : "Left out"} note="The chat model does this." />
        <Row term="top-k" value={plural(search.passages_sent, "passage")} note="You can choose another number under the question box." />
      </Group>

      <Group id="limits" description={FIXED}>
        <Row name="Largest file" value={formatBytes(limits.largest_file_bytes)} />
        <Row name="Passages for each person" value={most(limits.passages_per_account)} note={limits.passages_per_account !== null && "The admin has no such limit."} />
        <Row name="Passages on the whole server" value={most(limits.passages_in_all)} />
      </Group>

      <Group id="server" description={`${hosted ? "The hosted form of the RAG Observatory, which has no disk of its own." : "The full form of the RAG Observatory, which has a disk of its own."} ${FIXED}`}>
        <Row term="vector-store" value={hosted ? "In its database" : "On its own disk"} />
        <Row
          term="vector-index" name="The server’s own indexes"
          value={left("server_indexes") ? "Left out" : "Yes"} note={left("server_indexes")?.why ?? "Only the admin can build them."}
        />
      </Group>
    </>
  );
}

const most = (passages: number | null) => (passages === null ? "No limit" : formatNumber(passages));

function Group({ id, description, actions, children }: { id: (typeof GROUPS)[number]["id"]; description?: string | false; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Panel id={id} title={GROUPS.find((group) => group.id === id)!.title} description={description} actions={actions}>
      <dl className={LINES}>{children}</dl>
    </Panel>
  );
}

/** A setting under its name in the glossary (`term`), one of its own (`name`), or both, with what else there is to say about it. */
function Row({ term, name, value, note }: { term?: GlossaryId; name?: string; value: string; note?: React.ReactNode }) {
  return <Fact name={term ? <Term {...termOf(term)} {...(name && { name })} /> : name} value={value} note={note} />;
}

/**
 * A step that the server takes, with what it does (`on`). One the admin has turned off says what it would do (`off`),
 * and one that is left out for any other reason says that reason.
 */
function Step({ term, left, on, off }: { term: GlossaryId; left?: StudySetup["left_out"][number]; on?: React.ReactNode; off?: React.ReactNode }) {
  if (!left) return <Row term={term} value="On" note={on} />;
  return left.reason === "switched_off" ? <Row term={term} value="Off" note={off} /> : <Row term={term} value="Left out" note={left.why} />;
}

/** The name of a model, in one piece. */
function Whole({ children }: { children: React.ReactNode }) {
  return <span className="inline-block max-w-full">{children}</span>;
}
