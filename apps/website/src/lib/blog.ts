import { getCollection, type CollectionEntry } from 'astro:content';

export type BlogPost = CollectionEntry<'blog'>;

/** All blog posts, newest first. */
export async function getBlogPosts(): Promise<BlogPost[]> {
  const posts = await getCollection('blog');
  return posts.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Formats a post date as e.g. "June 16, 2026". */
export function formatPostDate(date: Date): string {
  return dateFormat.format(date);
}

/** The `YYYY-MM-DD` form of a post date, for `<time datetime>`. */
export function postDateAttribute(date: Date): string {
  return date.toISOString().slice(0, 10);
}
