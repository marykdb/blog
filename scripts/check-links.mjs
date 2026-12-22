import { existsSync, globSync, readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const site = new URL(process.env.BLOG_URL || 'https://blog.maryk.io/');
for (const file of globSync('**/index.html', {cwd: 'dist'})) {
  const page = new URL(file.replace(/index.html$/, ''), site);
  const html = readFileSync('dist/' + file, 'utf8');
  assert.ok(html.includes('rel="canonical" href="' + page.href + '"'), file);
  for (const [, path] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (/^https?:|^#/.test(path)) continue;
    assert.ok(!path.startsWith('/'), file + ' needs a relative URL for ' + path);
    const target = new URL(path, page);
    assert.ok(target.pathname.startsWith(site.pathname), path);
    const local = target.pathname.slice(site.pathname.length);
    assert.ok(existsSync('dist/' + local + (target.pathname.endsWith('/') ? 'index.html' : '')), path);
  }
}
