import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import { SITE_LANGS } from './src/lib/i18n.ts';

// GitHub Pages site served from the gitnetix.app custom domain (set in repo Settings → Pages).
export default defineConfig({
  site: 'https://gitnetix.app',
  base: '/',
  trailingSlash: 'always',
  integrations: [react(), sitemap({
    filter: (page) => !page.endsWith('/404/') && !page.endsWith('/account/'),
    // Each page's versions in the other languages, keyed by their URL segment (zh-hans → zh-Hans).
    ...(SITE_LANGS.length > 1 && { i18n: { defaultLocale: 'en', locales: Object.fromEntries(SITE_LANGS.map((l) => [l.toLowerCase(), l])) } }),
  })],
});
