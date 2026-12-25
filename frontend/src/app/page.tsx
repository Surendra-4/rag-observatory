import type { Metadata } from "next";
import { AccountDeletedNotice } from "@/components/home/AccountDeletedNotice";
import { AskedProvider } from "@/components/home/asked";
import { Closing } from "@/components/home/Closing";
import { Course } from "@/components/home/Course";
import { Example } from "@/components/home/Example";
import { Journal } from "@/components/home/Journal";
import { LabDemo } from "@/components/home/LabDemo";
import { Opening } from "@/components/home/Opening";
import { HomeHeader } from "@/components/home/WayIn";
import { SiteFooter } from "@/components/layout/SiteFooter";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import type { ExampleLibrary, ExampleQuestion } from "@/lib/example/types";

export const metadata: Metadata = {
  title: { absolute: "The RAG Observatory: learn how AI finds its answers" },
  description: "Ask your own files a question and open every step of the answer. Build and measure the indexes behind it. A place to study retrieval-augmented generation (RAG).",
};

// Of the example's files only this much goes along with the page: one question with its steps, and what the others ask.
const { documents, count } = libraryFile as ExampleLibrary;
const QUESTIONS = (questionsFile as unknown as ExampleQuestion[]).map(({ id, question, answer, citations, steps }) => ({ id, question, answer, citations, steps }));
const CHOICES = QUESTIONS.map(({ id, question }) => ({ id, question }));

export default function HomePage() {
  return (
    <>
      <HomeHeader />
      <main>
        <AccountDeletedNotice />
        <AskedProvider first={QUESTIONS[0]} questions={CHOICES}>
          <Opening />
          <Example documents={documents} passages={count} />
          <div className="mt-10 sm:mt-12"><Course /></div>
          <Journal />
          <LabDemo />
          <Closing />
        </AskedProvider>
      </main>
      <SiteFooter />
    </>
  );
}
