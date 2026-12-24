# Gitnetix website

Astro static site with React components (`src/components/*.tsx`, rendered to HTML at build time, no React in the browser), deployed to GitHub Pages by `.github/workflows/website.yml`.
It is rebuilt after every release (called from `release.yml`) and on pushes to `main` that touch `website/`.

```sh
bun install
bun run dev        # dev back-end (.env.dev.example copied to .env)
bun run dev prod   # production back-end (.env.prod.example)
```

- Release notes come from the repo's `CHANGELOG.md` (dated sections only), one page per version.
- Text goes through `t()` (`src/lib/t.ts`). `src/i18n/*.json` holds the translations the app's catalogs lack. `SITE_LANGS=en,fr,de,es,ja,zh-Hans bun run build` builds the six languages; the default is English only.
- `src/data/stories.json` adds a title, story and highlights to a version. Optional: without it the
  title is the first changelog line.
- Download links point at the latest GitHub release, with the file names `release.yml` uploads.
- `public/og.png` is the social card: tagline, platforms and the app's branch map, cropped from the home page demo.
- The home page demo copies the app's markup and class names; its look is the app's own stylesheet, scoped to the demo
  at build time (`src/pages/demo.css.ts`). `site.css` only adds what the demo window needs on a web page.
- The home page's film is made in `film/`, one language at a time (`film/README.md`). `public/film/` holds each film, its captions and its poster; `FILM` in `src/components/Home.tsx` lists the languages that show one. The app's first-run setup streams these files from gitnetix.app (`src/screens/Onboarding.tsx`): keep their names, installed versions ask for them.
