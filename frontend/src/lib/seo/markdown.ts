/**
 * What the site says to programs that read text and not pages: `/llms.txt` in the format of https://llmstxt.org (v2.1),
 * `/llms-full.txt`, and a Markdown copy of the guide, of every chapter, of the glossary and of every post, at the address of its page with `.md` at the end.
 * A program that asks for the page itself with `Accept: text/markdown` gets the copy too (`next.config.ts`). All of it is
 * made when the site is built, from the modules that the pages are made of.
 */

import { REPO } from "@/components/layout/SiteFooter";
import { CHAPTERS_PART, SECTIONS } from "@/components/learn/anchors";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import { COURSE } from "@/content/course";
import { POSTS } from "@/content/findings";
import type { ExampleLibrary, ExampleQuestion } from "@/lib/example/types";
import { dayInWords } from "@/lib/findings/posts";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import { plainly, type Chapter } from "@/lib/learn/course";
import { MAKER, SITE_NAME, TERMS_OF_USE, absolute } from "@/lib/site";
import { SUPPORT, waysToGive } from "@/lib/support";
import { formatBytes } from "@/lib/utils/format";
import { chapterTitle, textOfChapter } from "./chapterText";
import { heading, link, list, p, toMarkdown, type Block, type Words } from "./document";
import { GLOSSARY_IN_SHORT, GUIDE, TERMS, inPart, textOfGlossary, textOfGuide } from "./guideText";
import { textOfPost } from "./postText";

/** What the site is and for whom, in the words of the README's first paragraphs. `tests/unit/seo/llms.test.ts` holds them to it. */
export const ABOUT = {
  what: "A study platform for retrieval-augmented generation (RAG). You load your own files, ask them questions, and can open every step between a question and its answer. It is a learning guide for people who want to understand RAG by using it: students, developers, anyone curious. You do not need to know the vocabulary to start.",
  rag: "RAG lets a language model answer from texts it was never trained on: a program finds the passages that fit a question, and hands them to the model together with it. Most tools show you the answer and a list of sources. Here you also see how the passages were found and what exactly the model was sent, and you can change the parts and watch what that does.",
  open: "The home page, How it works and Findings can be read by everyone. For files of your own you make an account.",
} as const;

export const pathOf = ({ slug }: Pick<Post, "slug">): string => `/findings/${slug}`;
export const titleOf = ({ title, results }: Post): string => plainText(title, results.facts);
/** The short answer of a post, in one line, with the numbers that carry it. */
export const answerOf = ({ answer, results }: Post): string => plainText(answer, results.facts);

/** A page as a text of its own: its title, whose it is, its address, and what it says. */
const page = (title: string, path: string, blocks: readonly Block[], by?: Words): string =>
  toMarkdown([heading(1, title), ...(by ? [p(...by)] : []), p(`The page: ${absolute(path)}`), ...blocks]);

/** The chapters with what each teaches, as a list of links. `ending` is what their addresses have at the end. */
const chapters = (ending = ""): Block => list(COURSE.map((chapter) => [link(absolute(chapterPath(chapter.slug) + ending), chapterTitle(chapter)), `: ${plainly(chapter.line)}`]), true);

export const guideMarkdown = (): string => page(GUIDE.title, "/learn", [p(GUIDE.line), heading(2, CHAPTERS_PART.title), chapters(), p(link(absolute(GLOSSARY_PATH), TERMS.title), `: ${GLOSSARY_IN_SHORT}`), ...textOfGuide()]);

export const chapterMarkdown = (chapter: Chapter): string => page(chapterTitle(chapter), chapterPath(chapter.slug), textOfChapter(chapter));

export const glossaryMarkdown = (): string => page(TERMS.title, GLOSSARY_PATH, textOfGlossary());

export const postMarkdown = (post: Post): string =>
  page(titleOf(post), pathOf(post), textOfPost(post), ["By ", link(absolute(MAKER.page), MAKER.name), `, ${dayInWords(post.date)}. About ${new Intl.ListFormat("en-GB").format(post.topics)}.`]);

/** The worked example of the home page: its files, and its questions with their answers and what those rest on. */
function exampleMarkdown(): string {
  const { documents, passages } = libraryFile as ExampleLibrary;
  const questions = questionsFile as unknown as ExampleQuestion[];
  const titleOfPassage = (id: string): string => {
    const passage = passages.find(({ chunk_id }) => chunk_id === id);
    return documents.find(({ doc_id }) => doc_id === passage!.doc_id)!.title;
  };
  return page("The example on the home page", "/#example", [
    p(`${documents.length} files and ${questions.length} questions asked of them, with every step of each answer to open. The searches are real. No chat model wrote the answers: they were written in advance, from the passages that were found. A number in an answer leads to the passage it rests on.`),
    heading(2, "The files"),
    list(documents.map(({ title, author, year, edition, source, extract }) => [link(source, title), `, ${author}, ${year}. ${edition.replace(/\.$/, "")}. ${extract}`])),
    heading(2, "The questions"),
    ...questions.flatMap(({ question, answer, citations }) => [
      heading(3, question), p(answer),
      list(citations.map(({ rank, chunk_id, quote }) => [`[${rank}] ${titleOfPassage(chunk_id)}: “${quote}”`])),
    ]),
  ]);
}

/** A copy that stands alone says at its end where to read on, also to a program that is not shown the headers it came with. */
const alone = (text: string, more: readonly Block[] = []): string =>
  `${text}\n${toMarkdown([...more, p(`Everything there is to read on this site: ${absolute("/llms.txt")}`)])}`;

export const guideCopy = (): string => alone(guideMarkdown());

export const chapterCopy = (chapter: Chapter): string => alone(chapterMarkdown(chapter), [heading(2, CHAPTERS_PART.title), chapters(".md")]);

export const glossaryCopy = (): string => alone(glossaryMarkdown(), [heading(2, CHAPTERS_PART.title), chapters(".md")]);

export const postCopy = (post: Post): string => alone(postMarkdown(post), [
  heading(2, "Other questions"),
  list(POSTS.filter((other) => other !== post).map((other) => [link(absolute(`${pathOf(other)}.md`), titleOf(other))])),
]);

/** The public text of the site in one file, in the order to read it. */
export const llmsFull = (): string => [
  toMarkdown([heading(1, SITE_NAME), p(ABOUT.what), p(ABOUT.rag), p(ABOUT.open), p(`The site: ${absolute("/")}. Its code: ${REPO}`)]),
  exampleMarkdown(), guideMarkdown(), ...COURSE.map(chapterMarkdown), glossaryMarkdown(), ...POSTS.map(postMarkdown),
].join("\n");

export const llms = (): string => {
  const full = formatBytes(new TextEncoder().encode(llmsFull()).length);
  const entry = (path: string, name: string, about: string): Words => [link(/^https:/.test(path) ? path : absolute(path), name), `: ${about}`];
  return [
    `# ${SITE_NAME}\n\n> ${ABOUT.what}\n`,
    toMarkdown([
      p(ABOUT.rag),
      p(`${ABOUT.open} The guide, its chapters, the glossary and every post are also there as Markdown, at the address of the page with .md at its end. To cite one of them, or to send a person there, use the address without it.`),

      heading(2, GUIDE.title),
      p(GUIDE.line),
      list([
        ...COURSE.map((chapter) => entry(`${chapterPath(chapter.slug)}.md`, chapterTitle(chapter), plainly(chapter.line))),
        entry(`${GLOSSARY_PATH}.md`, TERMS.title, GLOSSARY_IN_SHORT),
        entry("/learn.md", "The first page", "the list of the chapters, every step from the file to the answer, and experiments to do, each with the way to its chapter."),
        ...SECTIONS.flatMap(({ id, title }) => { const about = inPart[id]; return about ? [entry(`/learn#${id}`, title, about())] : []; }),
      ]),

      heading(2, "Findings"),
      p(`Experiments on this site’s own pipeline, written up by ${MAKER.name}, who runs it. Each has its numbers, how they were measured and where they could be wrong. A script in the repository wrote every number.`),
      list(POSTS.map((post) => entry(`${pathOf(post)}.md`, titleOf(post), answerOf(post)))),

      heading(2, "The site and its code"),
      list([
        entry("/", "Home", "a worked example to open step by step, without an account."),
        entry("/findings", "All findings", "the list of the experiments, the newest first."),
        entry(MAKER.page, "About", "what the site is, who makes it, how the findings are made, and how to report a mistake."),
        ...(waysToGive() ? [entry(SUPPORT, "Support", "how to give something to the site, which is free to use.")] : []),
        entry("/privacy", "Privacy", "what the site keeps about its visitors, why, for how long, who can see it, and what they can ask for."),
        entry(TERMS_OF_USE.page, TERMS_OF_USE.title, "what people may do on the site, what it does not promise, and that their files stay theirs."),
        entry(REPO, "The repository", "the code of the site and its server, under the MITNC-1.1 licence, and how to run both yourself."),
        entry(`${REPO}/tree/main/scripts/findings`, "The scripts of the experiments", "what to run to make the numbers again."),
      ]),

      heading(2, "If there is room for more"),
      p("Nothing here is missing from the pages above."),
      list([
        entry("/llms-full.txt", "Everything in one file", `the example, the guide, its chapters, the glossary and every post, one after another. ${full}.`),
        entry("/findings/feed.xml", "Feed", "the Findings as an Atom feed, with their full text."),
      ]),
    ]),
  ].join("\n");
};

export const asText = (text: string): Response => new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });

/** A copy names its page as the original, so that a search engine lists the page, and the file that covers both. It also comes at the address of the page, so no cache may give it to a browser that did not ask for it. */
export const asMarkdown = (text: string, path: string): Response => new Response(text, {
  headers: {
    "Content-Type": "text/markdown; charset=utf-8",
    Link: `<${absolute(path)}>; rel="canonical", <${absolute("/llms.txt")}>; rel="describedby"; type="text/plain"`,
    Vary: "Accept",
  },
});
