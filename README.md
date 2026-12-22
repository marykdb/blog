# Maryk blog

Articles about [Maryk](https://maryk.io/), a Kotlin Multiplatform library for data modeling and storage.

Run `npm ci` with Node 22.23.4 or newer, then `npm run dev`. Use `npm run build` and `npm run preview` to check the static output.

The logo is a reduced WebP export of the [Maryk ribbon](https://github.com/marykdb/maryk/tree/main/branding).

## Publish an article

Add a Markdown file in `src/posts/` and a matching 800 × 400 cover SVG in `public/`. Use the article slug followed by `-cover.svg` for the illustration. Copy the front matter from a previous post, including an ISO publication timestamp with timezone. The description doubles as the article subtitle. The timestamp sorts posts newest first. Every file is published on push to main, including future dates. Keep drafts on a branch.

Second-level headings populate the article navigation. Use relative links such as `../maryk-0-15/` and `../maryk-0-15.svg` in posts. The build supplies absolute URLs in the full-text feed at `rss.xml`. Keep published slugs stable for links and feed IDs.

## Hosting

GitHub Actions reads the Pages URL at build time. Internal navigation, images and stylesheets are relative to the document. Canonical and feed URLs use the deployment URL. Run `BLOG_URL=https://marykdb.github.io/blog/ npm run build` to test a subdirectory deployment.

Only dist is deployed. Keep generated output and original high-resolution assets out of Git. The header and favicon share one image. Article covers are reused as thumbnails.
