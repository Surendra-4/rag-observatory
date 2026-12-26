import { chapterName, chapterPath, type ChapterSlug } from "./addresses";

/** A place of the course that a room leads to: a chapter, or a section of one with its title. */
export interface InTheCourse { slug: ChapterSlug; section?: { id: string; title: string } }

/** The way there, and what the link says. */
export function toTheCourse({ slug, section }: InTheCourse): { href: string; label: string } {
  return section ? { href: `${chapterPath(slug)}#${section.id}`, label: section.title } : { href: chapterPath(slug), label: chapterName(slug) };
}
