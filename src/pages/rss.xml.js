import {posts, base} from '../posts';
const xml = value => '<![CDATA[' + value.replaceAll(']]>', ']]]]><![CDATA[>') + ']]>';
export async function GET({site}) {
  const root = new URL(base, site);
  const items = await Promise.all(posts.map(async post => {
    const url = new URL(post.href, root);
    const html = (await post.page.compiledContent()).replace(/(src|href)="([^"]+)"/g,
      (_, key, path) => key + '="' + new URL(path, url).href + '"');
    return `<item><title>${xml(post.title)}</title><link>${url}</link>
      <guid isPermaLink="false">maryk-blog-${post.slug}</guid>
      <pubDate>${post.date.toUTCString()}</pubDate><category>${xml(post.topic)}</category>
      <description>${xml(post.description)}</description>
      <content:encoded>${xml(html)}</content:encoded></item>`;
  }));
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel><title>Maryk Blog</title><link>${root}</link><language>en</language>
<atom:link href="${root}rss.xml" rel="self" type="application/rss+xml"/>
<description>Building Maryk with Kotlin Multiplatform</description>${items.join('')}</channel></rss>`);
}
