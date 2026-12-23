import { defineMiddleware } from 'astro:middleware';
import { speak } from './lib/pageLang';

// Before each page, at build time: its texts, and the app's in the demo, come out in its language.
export const onRequest = defineMiddleware((ctx, next) => {
  speak(ctx.url.pathname);
  return next();
});
