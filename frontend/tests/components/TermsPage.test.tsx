import { readFileSync } from "node:fs";
import path from "node:path";
import { act, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Privacy from "@/app/privacy/page";
import sitemap from "@/app/sitemap";
import Terms, { metadata } from "@/app/terms/page";
import { REPO, SiteFooter } from "@/components/layout/SiteFooter";
import { llms } from "@/lib/seo/markdown";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { ANSWERED_WITHIN, COMPLAINT_ACKNOWLEDGED_WITHIN, COMPLAINT_DECIDED_WITHIN, FROM_AGE, MAKER, RUN_BY_MAKER, absolute } from "@/lib/site";
import { calledNowhere, codeIn, namedIn } from "../setup/appCode";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous" }) }));

const REPOSITORY = path.resolve(__dirname, "../../..");
/** A file of the repository, with every run of spaces and line breaks as one space. */
const read = (file: string) => readFileSync(path.join(REPOSITORY, file), "utf8");
const inOneLine = (text: string) => text.replace(/\s+/g, " ");

const PARTS = ["Who runs the site", "Who it is for", "What you get", "What you may do here", "Your files", "The answers", "Limits", "Closing an account", "The code", "When these terms change"];
const OF_PIPELINES = "Pipelines you pass on";
const WITH_THEM = PARTS.flatMap((part) => (part === "The answers" ? [part, OF_PIPELINES] : [part]));
const THE_LAW = "Which law applies";
/** With an address to write to, the page says who takes complaints, right after who runs the site. */
const WITH_ADDRESS = PARTS.flatMap((part) => (part === "Who runs the site" ? [part, "Complaints"] : [part]));

const titles = () => screen.getAllByRole("heading", { level: 2 }).map((title) => title.textContent);
/** What one part says, and its links. */
const part = (name: string) => screen.getByRole("region", { name });
const linksIn = (place: HTMLElement) => within(place).queryAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
const words = (html: string) => inOneLine(html.replace(/<script[^>]*>.*?<\/script>/g, " ").replace(/<[^>]+>/g, " "));

/** As the hosted site is built: together with its server, which has pipelines or has none. */
function builtWithItsServer(pipelines: boolean) {
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
  vi.stubEnv("RAG_PIPELINES__ENABLED", String(pipelines));
}

beforeEach(() => {
  for (const name of ["NEXT_PUBLIC_CONTACT_EMAIL", "NEXT_PUBLIC_TERMS_LAW", "NEXT_PUBLIC_ROOMS_BY_COUNTRY", "NEXT_PUBLIC_GITHUB_SPONSORS_URL", "NEXT_PUBLIC_UPI_ID", "NEXT_PUBLIC_UPI_NAME"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  act(() => noteWhatTheServerSays({}));
});

describe("the page of terms", () => {
  it("has a title, a sentence, a fixed date and every part", () => {
    render(<Terms />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Terms");
    expect(screen.getByText("Last updated 2 January 2027.")).toBeInTheDocument();
    expect(titles()).toEqual(PARTS);
    expect(document.body).toHaveTextContent(metadata.description!.match(/^.*?\./)![0]);
  });

  it("says who runs the public site, by the one place that names them, and claims nothing of a copy", () => {
    render(<Terms />);
    expect(part("Who runs the site")).toHaveTextContent(`At ${RUN_BY_MAKER} that is one person, ${MAKER.name}, who also makes it. A copy at another address is run by whoever set it up.`);
    expect(read("frontend/src/lib/site.ts")).toContain(`|| "https://${RUN_BY_MAKER}"`); // the address of the public site
    for (const folder of ["src/components/terms", "src/app/terms"]) expect(codeIn(folder), folder).not.toMatch(/Surendra|ragobservatory/);
  });

  it("gives the address that is set, and where none is the way to About", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", " hello@example.org ");
    const { unmount } = render(<Terms />);
    expect(linksIn(part("Who runs the site"))).toEqual([["hello@example.org", "mailto:hello@example.org"]]);
    expect(titles()).toEqual(WITH_ADDRESS);
    unmount();
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", " ");
    render(<Terms />);
    expect(linksIn(part("Who runs the site"))).toEqual([["About", "/about"]]);
    expect(part("Who runs the site")).toHaveTextContent("No address to write to is given here.");
    expect(document.body).not.toHaveTextContent(/complaint/i); // nobody to send one to
    expect(titles()).toEqual(PARTS);
  });

  it("names who takes complaints, where to send one, and how soon it is seen and decided", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", "hello@example.org");
    render(<Terms />);
    expect(part("Complaints")).toHaveTextContent(`Whoever runs the site takes complaints: at ${RUN_BY_MAKER} that is ${MAKER.name}.`);
    expect(part("Complaints")).toHaveTextContent(
      "I tell you within 24 hours that I have your complaint, and I decide it within 7 days. It costs you nothing. Say what is wrong and where, so that I can find it. If I will not do what you ask, I say why.",
    );
    expect(linksIn(part("Complaints"))).toEqual([["hello@example.org", "mailto:hello@example.org"]]);
    expect([COMPLAINT_ACKNOWLEDGED_WITHIN, COMPLAINT_DECIDED_WITHIN]).toEqual(["24 hours", "7 days"]);
  });

  it("says from what age it is for people, and what to do with an account below it, by the number the other pages use", () => {
    render(<Terms />);
    // The whole part: it says nothing of a parent who agrees, and promises to look for no account.
    expect(Array.from(part("Who it is for").querySelectorAll("p"), (p) => p.textContent)).toEqual([
      "The site is for people of 18 and over. If you are younger, please do not make an account.",
      "If you are under 18 and have an account, you may no longer use it. You, or a parent or guardian, can delete it on the Account page, or write to me.",
    ]);
    expect(linksIn(part("Who it is for"))).toEqual([["Account page", "/account"]]);
    expect([FROM_AGE, ANSWERED_WITHIN]).toEqual([18, "four weeks"]);
    // Every place that states an age takes it from the one number.
    for (const file of ["terms/TermsPage", "privacy/PrivacyPage", "auth/TermsLine", "newsletter/AskForm", "account/FindingsByMail"]) {
      expect(read(`frontend/src/components/${file}.tsx`), file).toContain("{FROM_AGE}");
    }
  });

  it("promises nothing that one person cannot hold, and takes no right away", () => {
    render(<Terms />);
    expect(part("What you get")).toHaveTextContent("The site is free to use. I do not promise that it always will be.");
    expect(part("What you get")).toHaveTextContent("It comes as it is. It can change, be slow, have mistakes in it, or be gone, for an hour or for good, and I may not say so beforehand. As far as the law allows, I am not liable for what you lose by that.");
    expect(part("What you get")).toHaveTextContent("Nothing on this page takes away a right that the law gives you and that terms cannot take away.");
  });

  it("says what people may not do", () => {
    render(<Terms />);
    const [rules, forbidden] = within(part("What you may do here")).getAllByRole("list");
    expect(Array.from(rules.children, (item) => (item.querySelector("ul") ? item.firstChild!.textContent!.trim() : item.textContent))).toEqual([
      "Do nothing here that breaks a law.",
      "Add only what you have the right to add. What other people wrote or made stays theirs, and so do their copyright, patents and trade marks.",
      "Leave out other people’s personal details, unless you have the right to use them here. Never add their health details or identity numbers, or anything private about a child.",
      "Do not add or ask for anything that:",
      "Do not try to break the site, to get round its limits, or to get at the files, conversations or accounts of others. If you find a way to, tell me, and do not use it.",
      "The chat model is there for questions about the files you can search here. Do not use it for other things.",
    ]);
    // Each head of what India wants a site that keeps what people add to tell them, in plain words.
    expect(Array.from(forbidden.children, (item) => item.textContent)).toEqual([
      "is obscene or pornographic, sexual about a child or harmful to one, or intrudes on someone’s privacy, their body included;",
      "insults or harasses people for their gender, race or origin, or stirs up violence between religions, castes or other groups;",
      "passes you off as someone else, lies about who it is from, or is false or misleading and you know it;",
      "threatens a country’s unity, independence, defence, safety, public order or ties with other countries, or insults a nation;",
      "calls for a crime, or gets in the way of looking into one;",
      "promotes gambling, money laundering, or an online game that is not allowed or that harms its players;",
      "is a virus, or other code made to break or slow a computer.",
    ]);
  });

  it("says what happens to whoever breaks the rules", () => {
    render(<Terms />);
    expect(part("What you may do here")).toHaveTextContent(
      "If you break these rules, I may at once remove what breaks them, close your account, or both. I report to the authorities what the law makes me report. If what you do here breaks a law, you can be punished under it.",
    );
  });

  it("says that files stay with whoever added them, and of the file itself what the Privacy page says", () => {
    render(<Terms />);
    expect(part("Your files")).toHaveTextContent("What you add stays yours.");
    expect(part("Your files")).toHaveTextContent("The site uses it for nothing else.");
    expect(part("Your files")).toHaveTextContent("To answer a question, the site sends it to the chat model, with the passages it found. That model may be the service of another company, in another country.");
    expect(part("Your files")).toHaveTextContent("The file itself is not kept, only what was read from it. That can be lost too, and so can an account. Always keep a copy of your own.");
    const privacy = read("frontend/src/components/privacy/PrivacyPage.tsx");
    expect(privacy).toContain("The file itself is not kept: it is deleted once its text has been read.");
    expect(privacy).toContain("It then sends your question and those passages to the chat model that whoever runs this site has chosen. That may be a company’s service");
  });

  it("says that an AI writes the answers and no person, that they can be wrong and are to be checked, and that none is advice", () => {
    render(<Terms />);
    expect(part("The answers")).toHaveTextContent("An AI model, the chat model, writes the answers. It is not a person. It can be wrong, also when it sounds sure. The passages that it was given come with each answer: check what it says against them before you rely on it.");
    expect(part("The answers")).toHaveTextContent("No answer is advice of any kind.");
  });

  it("says how an account is closed, by the button that there is", () => {
    render(<Terms />);
    expect(part("Closing an account")).toHaveTextContent("You can close your account at any time, with “Delete my account” on the Account page.");
    expect(part("Closing an account")).toHaveTextContent("I can close an account that breaks these terms, and delete what is in it.");
    expect(linksIn(part("Closing an account"))).toEqual([["Account page", "/account"]]);
    const controls = namedIn([document.body.textContent!]).filter((name) => name !== "I"); // whom the page speaks of
    expect(controls).toEqual(["Delete my account"]);
    expect(calledNowhere(controls, codeIn("src", "TermsPage"))).toEqual([]);
  });

  it("says that a change holds for whoever goes on using the site, and where to see that there was one", () => {
    render(<Terms />);
    expect(part("When these terms change")).toHaveTextContent("The date at the top is the day of the last change. If you go on using the site after that day, you agree to them as they are now.");
  });

  it("calls a gift one, where there is a way to give, and speaks of none where there is not", () => {
    const { unmount } = render(<Terms />);
    expect(document.body).not.toHaveTextContent(/gift|Support/);
    unmount();
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "https://github.com/sponsors/someone");
    render(<Terms />);
    expect(part("What you get")).toHaveTextContent("If you give something to the site (Support says how), it is a gift. It buys nothing, and changes nothing about what you can do here.");
    expect(linksIn(part("What you get"))).toEqual([["Support", "/support"]]);
  });

  it("leads nowhere outside the site but to the licence, and names no company", () => {
    render(<Terms />);
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href")!).filter((href) => !href.startsWith("/"))).toEqual([`${REPO}/blob/main/LICENSE`]);
    expect(document.querySelector("img, iframe, form, input")).toBeNull();
    const data = document.querySelector('script[type="application/ld+json"]')!.textContent!; // no one reads it, and it holds the addresses of the author
    expect(document.body.textContent!.replace(data, "")).not.toMatch(/vercel|neon|postgres|groq|openai|anthropic|claude|gemini|openrouter|ollama|google|github|resend|cloudflare/i);
  });
});

describe("the part on the law", () => {
  it.each([["not set", ""], ["blank", "  "]])("is not there where it is %s, and no country is named", (_, law) => {
    vi.stubEnv("NEXT_PUBLIC_TERMS_LAW", law);
    render(<Terms />);
    expect(titles()).not.toContain(THE_LAW);
    expect(document.body).not.toHaveTextContent(/\bThe law of\b|\bcourts?\b/);
    expect(codeIn("src")).not.toMatch(/The law of (?:the )?[A-Z]/);
  });

  it("is one sentence, with the country that is set", () => {
    vi.stubEnv("NEXT_PUBLIC_TERMS_LAW", " Norway ");
    render(<Terms />);
    expect(titles()).toEqual([...PARTS, THE_LAW]);
    expect(within(part(THE_LAW)).getByText("The law of Norway applies to these terms, and a dispute about them goes to the courts there.")).toBeInTheDocument();
  });
});

describe("where accounts and answers are offered only in some countries", () => {
  const SAID = "New accounts, and answers, are offered only in the countries where the chat model’s company offers its service. The pages to read are open everywhere.";

  it("says so where the site is built to say it, among what you get", () => {
    vi.stubEnv("NEXT_PUBLIC_ROOMS_BY_COUNTRY", " true ");
    render(<Terms />);
    expect(part("What you get")).toHaveTextContent(SAID);
  });

  it.each(["", "  ", "false", "1"])("says nothing of countries where the setting is %j", (value) => {
    vi.stubEnv("NEXT_PUBLIC_ROOMS_BY_COUNTRY", value);
    render(<Terms />);
    expect(document.body).not.toHaveTextContent(/countries where the chat model/);
  });

  it("is told of in the example file and in the guide", () => {
    expect(read("frontend/.env.example")).toContain("# NEXT_PUBLIC_ROOMS_BY_COUNTRY=true");
    expect(read("DEPLOYMENT.md")).toContain("`NEXT_PUBLIC_ROOMS_BY_COUNTRY`");
  });
});

describe("what it says of the limits is what the server does", () => {
  const server = codeIn("../src");
  const hosted = read("src/api/hosted.py");

  it("names three things that are limited for each account, and what is kept for it", () => {
    render(<Terms />);
    expect(part("Limits")).toHaveTextContent("So the server can limit how often you ask, search and add files, and how much it keeps for you.");
    for (const [action, rule] of [["questions", "questions"], ["searches", "searches"], ["adding", "adding"]]) {
      expect(server).toMatch(new RegExp(`^ {4}"${action}": _Action\\("Too many [^"]+", \\(\\("${rule}", \\("account",\\)\\)`, "m"));
      expect(server).toMatch(new RegExp(`^ {4}${rule}: Limit = Limit\\([1-9]`, "m"));
    }
    expect(hosted).toMatch(/"RAG_INGESTION__MAX_CHUNKS_PER_USER": "[1-9]\d*"/);
  });

  it("says what helps at a limit as the server says it", () => {
    render(<Terms />);
    expect(part("Limits")).toHaveTextContent("You can reach a limit. The site then says so, and what helps, such as waiting or deleting a file.");
    expect(server).toContain("{_ACTIONS[action].refused} Try again in {_in_words(wait)}.");
    expect(server).toContain("or delete a file first.");
  });

  it("gives no number, since each is a setting", () => {
    builtWithItsServer(true);
    act(() => noteWhatTheServerSays({ pipelines: true }));
    render(<Terms />);
    expect(part("Limits").textContent).not.toMatch(/\d|hundred|thousand/);
  });

  it("speaks of a day's questions for everyone only where the server shares them out: with pipelines", () => {
    const SHARED = "The chat model, too, may answer only so many questions a day, for one account and for everyone together.";
    const { unmount } = render(<Terms />);
    expect(part("Limits")).not.toHaveTextContent(/everyone together/);
    unmount();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    render(<Terms />);
    expect(part("Limits")).toHaveTextContent(SHARED);
    expect(server).toContain("In use where ``pipelines.enabled`` is on and ``calls_per_day`` is set.");
    expect(server).toContain("The chat model answers only so many questions a day for everyone together");
    expect(server).toContain("One account can ask the chat model {n} times a day");
    for (const name of ["CALLS_PER_DAY", "QUESTIONS_PER_ACCOUNT_PER_DAY"]) expect(hosted).toMatch(new RegExp(`"RAG_CHAT_BUDGET__${name}": "[1-9]\\d*"`));
  });
});

describe("what it says of the licence is what the licence says", () => {
  const licence = inOneLine(read("LICENSE"));

  it("names it as the file does, leads to the file, and calls the code public and nothing more", () => {
    act(() => noteWhatTheServerSays({ pipelines: true }));
    render(<Terms />);
    const said = part("The code");
    expect(within(said).getByText(/^The code of the site/)).toHaveTextContent(/^The code of the site is public, under the MITNC-1\.1 licence\.$/);
    expect(linksIn(said)).toEqual([["MITNC-1.1 licence", `${REPO}/blob/main/LICENSE`]]);
    expect(licence).toMatch(/^MIT \+ No Capture License \(MITNC-1\.1\) SPDX-License-Identifier: LicenseRef-MITNC-1\.1 /);
    expect(document.body.textContent).not.toMatch(/open[- ]source|\bMIT\b|\blicense\b/i);
  });

  it("says of a file of code what its first two lines say, and what the licence asks of whoever passes it on", () => {
    act(() => noteWhatTheServerSays({ pipelines: true }));
    render(<Terms />);
    expect(part(OF_PIPELINES)).toHaveTextContent("Such a file begins with two lines about its licence: parts of it are from the RAG Observatory, and stay under the licence of the site’s code.");
    const [, lines] = read("src/pipelines/export/code.py").match(/^PARTS_ARE_FROM = \(\n([\s\S]*?)^\)/m)!;
    expect(lines.trimEnd().split("\n").map((line) => line.trim())).toEqual([
      'f"Parts of this file are from The RAG Observatory: {SOURCE}",',
      '"They stay under its license (SPDX: LicenseRef-MITNC-1.1): see the file LICENSE there.",',
    ]);
    expect(part(OF_PIPELINES)).toHaveTextContent("Whoever passes the file on has to leave those lines in it, and send the text of the licence along.");
    expect(licence).toContain("Every copy or substantial portion of the Work must keep the above copyright notice, this entire license (including Sections 1 and 2), the SPDX identifier, and any attribution");
  });

  it("says of a link what the Privacy page says", () => {
    act(() => noteWhatTheServerSays({ pipelines: true }));
    render(<Terms />);
    expect(part(OF_PIPELINES)).toHaveTextContent("A pipeline that you put together in Build is yours, and you may pass it on, as a link or as a file. A link cannot be taken back.");
    expect(read("frontend/src/components/privacy/PrivacyPage.tsx")).toContain("and a link cannot be taken back.");
  });
});

describe("where the server has pipelines, and where it has none", () => {
  const ABOUT_THEM = /[Pp]ipeline|\bBuild\b|\bEvaluate\b/;

  it("says nothing of them in what is sent where there are none, or where the build does not know", () => {
    const nobodyKnows = words(renderToString(<Terms />));
    builtWithItsServer(false);
    const none = words(renderToString(<Terms />));
    expect(none).toBe(nobodyKnows);
    expect(none).not.toMatch(ABOUT_THEM);
  });

  it("has them in what is sent where the two are built together", () => {
    builtWithItsServer(true);
    act(() => noteWhatTheServerSays({ pipelines: true }));
    render(<Terms />);
    expect(titles()).toEqual(WITH_THEM);
    expect(words(renderToString(<Terms />))).toContain("A pipeline that you put together in Build is yours");
  });

  it("goes by what the server says, once it has said it", () => {
    render(<Terms />);
    expect(titles()).toEqual(PARTS);
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(titles()).toEqual(WITH_THEM);
    act(() => noteWhatTheServerSays({}));
    expect(titles()).toEqual(PARTS);
  });
});

describe("getting to it", () => {
  it("stands in the foot right after Privacy", () => {
    render(<SiteFooter />);
    const links = linksIn(screen.getByRole("navigation", { name: "Footer" }));
    expect(links[links.findIndex(([name]) => name === "Privacy") + 1]).toEqual(["Terms", "/terms"]);
  });

  it("points to the Privacy page once, and that page to it once", () => {
    const { container: terms } = render(<Terms />);
    expect(terms.querySelectorAll('a[href^="/privacy"]')).toHaveLength(1);
    const { container: privacy } = render(<Privacy />);
    const [link, ...others] = privacy.querySelectorAll('a[href^="/terms"]');
    expect(link.textContent).toBe("Terms page");
    expect(others).toEqual([]);
  });

  it("is in the sitemap, and in what programs are given to read", () => {
    expect(sitemap().map(({ url }) => url)).toContain(absolute("/terms"));
    expect(llms()).toContain(`- [Terms](${absolute("/terms")}): what people may do on the site, what it does not promise, and that their files stay theirs.\n`);
  });
});
