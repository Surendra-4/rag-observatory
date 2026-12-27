import { AccountDeletedNotice } from "@/components/home/AccountDeletedNotice";
import { forCard } from "@/components/home/answered";
import { AskedProvider } from "@/components/home/asked";
import { Closing } from "@/components/home/Closing";
import { Course } from "@/components/home/Course";
import { Example } from "@/components/home/Example";
import { Journal } from "@/components/home/Journal";
import { LabDemo } from "@/components/home/LabDemo";
import { Opening } from "@/components/home/Opening";
import { ServedSteps } from "@/components/home/ServedSteps";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { JsonLd } from "@/components/seo/JsonLd";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import type { ExampleLibrary, ExampleQuestion } from "@/lib/example/types";
import { pageMeta } from "@/lib/seo/meta";
import { homeGraph } from "@/lib/seo/schema";

export const metadata = pageMeta({
  kind: "page",
  path: "/",
  title: { absolute: "The RAG Observatory: learn RAG by opening every step" },
  description: "Learn how retrieval-augmented generation (RAG) finds an answer: try an example in your browser, open every step behind it, then ask your own files. The code is public.",
  markdown: true,
});

// Of the example's files only this much goes along with the page: one question with its answer and its passages, what the others ask,
// and the steps of the first as text.
const { documents, count } = libraryFile as ExampleLibrary;
const QUESTIONS = questionsFile as unknown as ExampleQuestion[];
const CHOICES = QUESTIONS.map(({ id, question }) => ({ id, question }));

export default function HomePage() {
  return (
    <>
      {/* The header over it is the frame's (AppFrame), as on every page. */}
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <AccountDeletedNotice />
        <AskedProvider first={forCard(QUESTIONS[0])} questions={CHOICES}>
          <Opening />
          <Example documents={documents} passages={count}><ServedSteps asked={QUESTIONS[0]} documents={documents} /></Example>
          <div className="mt-10 sm:mt-12"><Course /></div>
          <Journal />
          <LabDemo />
          <Closing />
        </AskedProvider>
      </main>
      <SiteFooter />
      <JsonLd graph={homeGraph(metadata)} />
    </>
  );
}
