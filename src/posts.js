const modules = import.meta.glob('./posts/*.md', {eager: true});
export const base = import.meta.env.BASE_URL.replace(/\/$/, '') + '/';
export const posts = Object.entries(modules).map(([file, page]) => {
  const slug = file.split('/').pop().slice(0, -3);
  const words = page.rawContent().trim().split(/\s+/).length;
  return {...page.frontmatter, slug, page, href: slug + '/',
    minutes: Math.max(1, Math.ceil(words / 210)),
    date: new Date(page.frontmatter.published)};
}).sort((a,b) => b.date - a.date);
export const format = date => date.toLocaleDateString('en-GB', {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
});
