import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { HomeSearch } from "@/components/home/HomeSearch";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { buttonClass } from "@/components/ui/Button";
import { ArrowUpIcon, PeopleIcon, SearchIcon } from "@/components/ui/icons";

const REPO = "https://github.com/Surendra-4/vectorflow-rag";

const STEPS = [
  { Icon: ArrowUpIcon, title: "Add your files", text: "Drop in PDFs, Word documents, spreadsheets or plain text." },
  { Icon: SearchIcon, title: "Ask in plain words", text: "Ask the way you would ask a person. Look in every file, or just one." },
  { Icon: () => <span aria-hidden="true" className="rounded bg-marker px-1.5 text-base font-extrabold text-marker-fg">Aa</span>, title: "See where it says so", text: "Every answer comes with the passage it was found in, and the line marked." },
];

export default function HomePage() {
  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-[90rem] items-center gap-6 px-4 py-4 sm:px-8">
          <Logo />
          <nav aria-label="Main" className="mx-auto hidden gap-8 font-semibold text-fg-muted md:flex">
            <a href="#how" className="rounded hover:text-fg">How it works</a>
            <a href={REPO} className="rounded hover:text-fg">GitHub</a>
          </nav>
          <div className="ml-auto flex items-center gap-1 md:ml-0">
            <Link href="/login" className={buttonClass({ variant: "ghost" })}>Log in</Link>
            <Link href="/signup" className={buttonClass()}>Sign up</Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[90rem] px-4 pb-20 text-center sm:px-8">
        <h1 className="mt-12 text-[2.75rem] font-extrabold leading-[1.02] tracking-[-0.04em] sm:mt-20 sm:text-[4.25rem]">Ask your files anything.</h1>
        <p className="mx-auto mt-4 max-w-[46rem] text-xl text-fg-muted">Drop in PDFs, Word docs and spreadsheets. Get answers that point to the exact line.</p>
        <HomeSearch />

        <section id="how" className="mt-28 text-left">
          <h2 className="text-center text-[2rem] font-extrabold tracking-[-0.03em] sm:text-[2.5rem]">How it works</h2>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {STEPS.map(({ Icon, title, text }, i) => (
              <li key={title} className="rounded-panel bg-surface-raised p-7">
                <span className="grid h-12 w-12 place-items-center rounded-full bg-surface text-xl shadow-card"><Icon /></span>
                <h3 className="mt-5 text-xl font-extrabold"><span className="sr-only">{i + 1}. </span>{title}</h3>
                <p className="mt-2 text-lg text-fg-muted">{text}</p>
              </li>
            ))}
          </ol>
          <p className="mx-auto mt-10 flex max-w-[44rem] items-start justify-center gap-3 text-lg text-fg-muted">
            <PeopleIcon className="mt-1 shrink-0" /><span><strong className="text-fg">Files are shared.</strong> Everyone with an account can search what is added, so keep private files out.</span>
          </p>
          <div className="mt-10 text-center"><Link href="/signup" className={buttonClass({ variant: "ask", size: "lg" })}>Get started, it’s quick</Link></div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-[90rem] flex-wrap items-center justify-between gap-4 px-4 py-8 text-fg-muted sm:px-8">
          <Logo className="text-fg" />
          <a href={REPO} className="rounded hover:text-fg hover:underline">Run it on your own computer</a>
          <ThemeToggle />
        </div>
      </footer>
    </>
  );
}
