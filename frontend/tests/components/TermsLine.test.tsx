import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { CountsLine } from "@/components/auth/CountsLine";
import { TermsLine } from "@/components/auth/TermsLine";
import { FROM_AGE, PARENT_AGREES_BELOW } from "@/lib/site";
import { codeIn } from "../setup/appCode";

describe("what is said where an account is made", () => {
  const said = () => document.body.textContent!;

  it("is what they agree to, what making it confirms of their age, that an AI answers, and where the questions go", () => {
    render(<TermsLine />);
    expect(said()).toBe(
      "By making an account you agree to the Terms. " +
      `You also confirm that you are ${FROM_AGE} or over and, if under ${PARENT_AGREES_BELOW}, that a parent or guardian agrees for you. ` +
      "AI, not a person, writes the answers. It can be wrong: check them. Your questions, with passages from your files, go to it: the Privacy page says the rest.",
    );
    expect(screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Terms", "/terms"], ["Privacy page", "/privacy"]]);
  });

  it("names no company: the Privacy page does that, from what whoever runs the site set", () => {
    render(<TermsLine />);
    expect(said()).not.toMatch(/ of [A-Z]|company/);
    expect(codeIn("src/components/auth", "brandIcons")).not.toMatch(/anthropic|openai|groq|gemini|openrouter|NEXT_PUBLIC_CHAT_SERVICE/i);
  });

  it("is a few lines in a form, with the line on counting, and not a page of its own", () => {
    render(<><TermsLine /><CountsLine /></>);
    expect(said().split(/\s+/).length).toBeLessThanOrEqual(80);
  });
});
