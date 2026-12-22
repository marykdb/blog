import {defineConfig} from 'astro/config';

const url = new URL(process.env.BLOG_URL || 'https://blog.maryk.io/');
export default defineConfig({
  site: url.origin,
  base: url.pathname,
  trailingSlash: 'always',
  vite: { build: { assetsInlineLimit: 0 } },
});
