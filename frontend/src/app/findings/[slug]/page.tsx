import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PostPage } from "@/components/findings/PostPage";
import { POSTS } from "@/content/findings";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";

// Every post is made when the site is built. Any other address is answered when it is asked for, and not with the one
// "not found" page made in advance (`dynamicParams = false`): that one is made for no address, so the frame around it
// (components/layout/AppFrame.tsx) would be another one in the browser.
export const generateStaticParams = () => POSTS.map(({ slug }) => ({ slug }));

type Props = { params: Promise<{ slug: string }> };

async function postAt({ params }: Props): Promise<Post> {
  const { slug } = await params;
  return POSTS.find((post) => post.slug === slug) ?? notFound();
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { title: question, answer, date, results: { facts } } = await postAt(props);
  const [title, description] = [plainText(question, facts), plainText(answer, facts)];
  return { title, description, openGraph: { type: "article", title, description, publishedTime: date } };
}

export default async function Page(props: Props) {
  const post = await postAt(props);
  const at = POSTS.indexOf(post);
  // In the order of the list, and after its end from the start again.
  return <PostPage post={post} others={[...POSTS.slice(at + 1), ...POSTS.slice(0, at)].slice(0, 3)} />;
}
