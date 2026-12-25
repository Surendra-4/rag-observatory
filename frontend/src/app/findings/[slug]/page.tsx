import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PostPage } from "@/components/findings/PostPage";
import { JsonLd } from "@/components/seo/JsonLd";
import { POSTS } from "@/content/findings";
import { othersAfter } from "@/lib/findings/posts";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { pictureOf } from "@/lib/og/post";
import { pageMeta } from "@/lib/seo/meta";
import { postGraph } from "@/lib/seo/schema";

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
  const post = await postAt(props);
  const { slug, title, answer, head, date, results: { facts } } = post;
  return pageMeta({
    kind: "article",
    path: `/findings/${slug}`,
    title: plainText(head?.title ?? title, facts),
    description: plainText(head?.description ?? answer, facts),
    published: date,
    markdown: true,
    feed: true,
    picture: pictureOf(post),
  });
}

export default async function Page(props: Props) {
  const post = await postAt(props);
  return <><PostPage post={post} others={othersAfter(post, POSTS)} /><JsonLd graph={postGraph(post)} /></>;
}
