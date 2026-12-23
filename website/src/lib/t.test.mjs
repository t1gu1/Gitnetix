// bun test website/src/lib/: the demo's made-up dates and branch names in a page's language.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setCatalog } from '../../../src/i18n/index.ts';
import { branchWords } from '../components/demo/charts.tsx';
import { when } from './t.ts';

test("the demo's dates follow the page's language", () => {
  assert.equal(when('4d ago'), '4d ago');
  setCatalog('fr', { 'just now': "à l'instant" });
  const plain = (s) => s.replace(/\s/g, ' ');
  assert.equal(plain(when('4d ago')), 'il y a 4 j');
  assert.equal(plain(when('30 min ago')), 'il y a 30 min');
  assert.equal(plain(when('2 weeks ago')), 'il y a 2 sem.');
  assert.equal(when('yesterday'), 'hier');
  assert.equal(when('just now'), "à l'instant");
  assert.equal(when('Oct 8'), '8 oct.');
  assert.equal(when('Sep 30, 2026'), '30 sept. 2026');
  setCatalog('ja', { 'just now': 'たった今' });
  assert.equal(plain(when('4d ago')), '4 日前');
  assert.equal(when('Oct 8'), '10月8日');
  setCatalog('en', {});
});

test('a branch takes its name from the Latin words of a text', () => {
  assert.equal(branchWords('Déplacer la barre latérale'), 'deplacer-la-barre-laterale');
  assert.equal(branchWords('Stream agent steps in the worktree', 3), 'stream-agent-steps');
  assert.equal(branchWords('ブランチを絞り込む'), '');
});
