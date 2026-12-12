// bun test website/src/lib/: the site's language paths (i18n.ts), with the languages of a preview build.
// Bun only: its import.meta.env is process.env, which stands in for the BASE_URL Astro sets.
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.BASE_URL = '/';
process.env.SITE_LANGS = 'ja, zh-Hans,en';
const { SITE_LANGS, localePaths, langOf, pathIn } = await import('./i18n.ts');

test('English first, the others under their code in lowercase', () => {
  assert.deepEqual(SITE_LANGS, ['en', 'ja', 'zh-Hans']);
  assert.deepEqual(localePaths().map((p) => p.params.locale), [undefined, 'ja', 'zh-hans']);
});

test('a path read and moved to another language', () => {
  assert.equal(langOf('/zh-hans/pricing/'), 'zh-Hans');
  assert.equal(langOf('/releases/0.47.0/'), 'en');
  assert.equal(pathIn('/zh-hans/pricing/', 'en'), '/pricing/');
  assert.equal(pathIn('/pricing/', 'ja'), '/ja/pricing/');
  assert.equal(pathIn('/ja/', 'zh-Hans'), '/zh-hans/');
});
