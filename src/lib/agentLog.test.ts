// Checks what an agent's reply asks of you: a pick among options (question cards) or a sign-in (Sign in buttons).
// Run: bun test src/lib/agentLog.test.ts
//
// Every reply someone shares where the app got this wrong (a card for a reply that asks nothing, no card for one that
// asks, a missing or extra Sign in button) becomes a case here, in its own words and language, before the fix.
import { expect, test } from "bun:test";

import type { AgentSession, LogLine } from "../api/types";
import { lastWorkIn, questions, shownStatus, signInLinks, signInsNamed, subagents, subState } from "./agentLog";

// A turn that ended on `reply`.
const turn = (reply: string): LogLine[] => [
  { kind: "ai", text: `✦ ${reply}`, at: 1 },
  { kind: "wait", text: "◆ Waiting for your review", at: 2 },
];

test("a closing list under \"Where to start\" offers its items, even with a note after it", () => {
  const reply = "Voici les 10 idées.\n\n## Par où commencer\n\n1. Les idées 2 et 5.\n2. Les idées 1 et 3 ensemble.\n3. L'idée 6.\n\nJe n'ai rien écrit dans le repo.";
  expect(questions(turn(reply))).toEqual([
    { id: "", text: "Par où commencer", opts: [{ n: "1", label: "Les idées 2 et 5." }, { n: "2", label: "Les idées 1 et 3 ensemble." }, { n: "3", label: "L'idée 6." }] },
  ]);
  expect(questions(turn("**Where to start**\n1. Fix the cache.\n2. Ship the PR."))).toHaveLength(1);
});

test("a closing list of steps asks nothing", () => {
  expect(questions(turn("## Pour commencer\n\n1. Installe Bun.\n2. Lance `bun run app`."))).toEqual([]);
  expect(questions(turn("Changes:\n1. Fixed the cache.\n2. Started the server."))).toEqual([]);
});

// Shared reply: the card offered the six fixes as options because of "which your notes already list".
const SUMMARY =
  "I fixed all six findings and the `plan: null` case across 10 files. Nothing is committed. The TypeScript check, the sign-in matcher tests and all 352 core tests pass. In a parallel run, 2 tests fail and the failing pair changes each run. They fail in the shared busy counter in `rpc.rs`, which your notes already list as a flake, and all pass one at a time.\n\n" +
  "1. **Phone polling.** The phone card no longer asks the server every 2 s. The engine now sends a `phonesChanged` event when a phone pairs or reconnects (`phone.rs`). The UI reloads the phone list on that event and on `liveChanged`. The pairing code pauses while the app is idle and fetches a fresh one when you come back.\n\n" +
  '2. **Sign-in cards.** A server now also counts as asked for in two more places:\n   - a list item under a line that asks and ends with ":"\n   - a line holding only the name, such as `**Stripe**`, directly above a line that asks\n\n   Matching whole paragraphs would have broken the existing "only mentions" test, so I didn\'t do that. Both cases are in `agentLog.test.ts`.\n\n' +
  "3. **Stop race.** After Stop, the session is marked as stopping until its process is gone. A message you send in that window shows the agent as working with your message queued. The message goes out as a normal new run once the old process exits, so two runs never share a session. Quit also kills runs that are still stopping. A new test, `a_message_after_stop_waits_for_the_stopped_process`, covers this.\n\n" +
  "4. **Non-Claude Stop.** Only Claude runs wait for the sign-in renewal now. On quit, a session with no AI set still waits, to be safe.\n\n" +
  '5. **Team Subscribe.** If you already own or admin an enterprise, the modal offers it first, then "New". The back-end refuses checkout for an enterprise that\'s already subscribed, so this can\'t double-charge. I checked it in a browser against the local back-end, with no Stripe call:\n\n   ![Team Subscribe offers the enterprise you already own](/tmp/shared/team-subscribe-picks-owned-enterprise.png)\n\n' +
  '6. **Text and plan.** The scanner text now points to the "Gitnetix on your phone" card. The companion hint now says the address is 127.0.0.1 plus the port. I also updated the website comment. A new `paid()` helper treats `plan: null` as free in all six checks in `Account.tsx`.\n\n' +
  "I didn't run the phone pairing event or the idle pause with a real phone, or the Stop fix with a real Claude process. Those are covered by compile, typecheck and unit tests only.";

test("a summary of changes asks nothing, even with \"which\" in the paragraph over it", () => {
  expect(questions(turn(SUMMARY))).toEqual([]);
  // A pick word in a statement tells you something; only its last sentence over the list could ask.
  expect(questions(turn("I kept the API, which is stable. Changes:\n1. Renamed the hook.\n2. Dropped the poll."))).toEqual([]);
  expect(questions(turn("J'ai gardé l'approche que tu as choisie.\n\n1. Le cache est vidé au démarrage.\n2. Le serveur redémarre seul."))).toEqual([]);
  expect(questions(turn("Ich habe drei Dinge geändert, welche die Tests prüfen.\n\n1. Der Cache wird geleert.\n2. Der Server startet neu."))).toEqual([]);
  expect(questions(turn("He cambiado tres archivos.\n\n1. `app.rs`: vacía la caché.\n2. `rpc.rs`: reinicia el servidor."))).toEqual([]);
  expect(questions(turn("我修改了三个文件。\n\n1. 清空缓存。\n2. 重启服务器。"))).toEqual([]);
});

test("a question over its options asks in any language, with its own question mark", () => {
  const opts = (...labels: string[]) => labels.map((label, i) => ({ n: String(i + 1), label }));
  expect(questions(turn("Voilà le plan.\n\nQuelle base de données veux-tu ?\n1. SQLite\n2. Postgres"))).toEqual([{ id: "", text: "Quelle base de données veux-tu ?", opts: opts("SQLite", "Postgres") }]);
  expect(questions(turn("¿Qué base de datos prefieres?\n1. SQLite\n2. Postgres"))).toHaveLength(1);
  expect(questions(turn("Welche Datenbank soll ich nehmen?\n1. SQLite\n2. Postgres"))).toHaveLength(1);
  expect(questions(turn("Какую базу данных выбрать?\n1. SQLite\n2. Postgres"))).toHaveLength(1);
  // Fullwidth "？" (Chinese, Japanese) and Arabic "؟", in bold as the agent may write it.
  expect(questions(turn("**你想用哪个数据库？**\n1. SQLite\n2. Postgres"))).toEqual([{ id: "", text: "你想用哪个数据库？", opts: opts("SQLite", "Postgres") }]);
  expect(questions(turn("どちらのデータベースにしますか？\n1. SQLite\n2. Postgres"))).toHaveLength(1);
  expect(questions(turn("أي قاعدة بيانات تفضل؟\n1. SQLite\n2. Postgres"))).toHaveLength(1);
  // Bullets under a question count too.
  expect(questions(turn("¿Cuál dejo?\n- La caché\n- El servidor"))).toEqual([{ id: "", text: "¿Cuál dejo?", opts: opts("La caché", "El servidor") }]);
});

test("several lettered questions each get their options, in any script", () => {
  const reply = "Deux choses avant de commencer.\n\nA. Quelle base ?\n1. SQLite\n2. Postgres\n\nB. 哪个端口？\n1. 3000\n2. 8080";
  expect(questions(turn(reply)).map((q) => [q.id, q.opts.length])).toEqual([["A", 2], ["B", 2]]);
});

test("a reply in German, Spanish, Japanese or Chinese ends on its lettered questions, as the format asks", () => {
  const ids = (reply: string) => questions(turn(reply)).map((q) => [q.id, q.opts.length]);
  expect(ids("Ich habe den Cache repariert. Nicht geprüft: Windows.\n\nA. Welchen Branch soll ich nehmen?\n1. main\n2. develop\n\nB. Soll ich die Tests behalten?\n1. Ja\n2. Nein")).toEqual([["A", 2], ["B", 2]]);
  expect(ids("He arreglado la caché. Sin probar: Windows.\n\nA. ¿Qué rama uso?\n1. main\n2. develop\n\nB. ¿Mantengo las pruebas?\n1. Sí\n2. No")).toEqual([["A", 2], ["B", 2]]);
  expect(ids("キャッシュを修正しました。Windows では未確認です。\n\nA. どのブランチを使いますか？\n1. main\n2. develop\n\nB. テストは残しますか？\n1. はい\n2. いいえ")).toEqual([["A", 2], ["B", 2]]);
  expect(ids("我修复了缓存。未在 Windows 上测试。\n\nA. 用哪个分支？\n1. main\n2. develop\n\nB. 保留测试吗？\n1. 保留\n2. 删除")).toEqual([["A", 2], ["B", 2]]);
  // Japanese often ends a question with 「か。」 instead of a question mark; a statement ends otherwise.
  expect(ids("どちらのデータベースにしますか。\n1. SQLite\n2. Postgres")).toEqual([["", 2]]);
  expect(ids("3つのファイルを変更しました。\n\n1. `app.rs`：キャッシュを消すかどうか確認します。\n2. `rpc.rs`：サーバーを再起動します。")).toEqual([]);
});

test("a pick named without a question mark still asks, unless it is a statement", () => {
  expect(questions(turn("Which one should I keep:\n1. The cache.\n2. The poll."))).toHaveLength(1);
  expect(questions(turn("Choose one.\n1. The cache.\n2. The poll."))).toHaveLength(1);
  expect(questions(turn("1. The cache.\n2. The poll.\n\nLet me know which one you want."))).toHaveLength(1);
  expect(questions(turn("1. Le cache.\n2. Le poll.\n\nRéponds 1 ou 2."))).toHaveLength(1);
});

test("a list of questions to answer, in any script, offers no options", () => {
  expect(questions(turn("I need two answers?\n1. Which port?\n2. Which host?"))).toEqual([]);
  expect(questions(turn("有两个问题？\n1. 用哪个端口？\n2. 用哪个主机？"))).toEqual([]);
});

test("a sign-in link keeps its English text in a reply in any language; a link to this computer is no sign-in", () => {
  const reply = "Stripe doit être connecté pour créer le prix.\n\n[Sign in to Stripe](https://dashboard.stripe.com/stripecli/confirm_auth?t=abc) code `brisk-cozy-amaze`";
  expect(signInLinks(reply)).toEqual([{ label: "Sign in to Stripe", url: "https://dashboard.stripe.com/stripecli/confirm_auth?t=abc" }]);
  expect(signInLinks("[Sign in](http://localhost:3000/login)")).toEqual([]);
});

const signIns = ["claude.ai Google Drive", "plugin:stripe:stripe"];

test("a server named on a line that asks you to sign in shows its card", () => {
  expect(signInsNamed("Google Drive needs authentication. Authorize it in your claude.ai connector settings.", signIns)).toEqual(["claude.ai Google Drive"]);
  expect(signInsNamed("I can't reach Stripe.\nSign in to Stripe, then I'll create the plan.", signIns)).toEqual(["plugin:stripe:stripe"]);
  expect(signInsNamed("Stripe isn't connected yet.", signIns)).toEqual(["plugin:stripe:stripe"]);
  expect(signInsNamed("The `stripe` MCP server needs authentication.", signIns)).toEqual(["plugin:stripe:stripe"]);
});

test("a sign-in word quoted in code asks nothing", () => {
  // A code review quoting this matcher's own test string showed a Google Drive card.
  const review = '- `"These MCP servers need authentication:\\n- claude.ai Google Drive"` returns `[]`, so no card shows.';
  expect(signInsNamed(review, signIns)).toEqual([]);
  expect(signInsNamed("Here is the test:\n```ts\nsignInsNamed(\"Google Drive needs authentication.\")\n```\nAll green.", signIns)).toEqual([]);
});

test("a server listed under a line that asks, or alone over one, shows its card", () => {
  const list = "These MCP servers need authentication:\n\n- claude.ai Google Drive\n- plugin:stripe:stripe\n\nAuthorize them, then ask again.";
  expect(signInsNamed(list, signIns)).toEqual(signIns);
  expect(signInsNamed("**Stripe**\nI need you to sign in before I can create the price.", signIns)).toEqual(["plugin:stripe:stripe"]);
  // A list under a line that asks nothing.
  expect(signInsNamed("Tools I used:\n- Google Drive\n- Stripe", signIns)).toEqual([]);
});

test("a server the reply only mentions asks nothing", () => {
  const reply = "**How each sign-in is kept**\n- **claude.ai connectors (Google Drive).** These stay on your claude.ai account.\n- Sign-ins are saved in `~/.claude/.credentials.json`.";
  expect(signInsNamed(reply, signIns)).toEqual([]);
  expect(signInsNamed("Done. The Stripe plan is live.", signIns)).toEqual([]);
  expect(signInsNamed("", signIns)).toEqual([]);
});

test("a worktree run whose reply asks nothing is done and turns Done green; one that asks waits for you", () => {
  // Done beside Send turns green on the same check: no question, no sign-in.
  const run = (reply: string) => ({ status: "waiting", worktree: true, lines: turn(reply), signIns: [] }) as unknown as AgentSession;
  expect(shownStatus(run(SUMMARY), "feat/cache")).toBe("done");
  expect(shownStatus(run("どちらのデータベースにしますか？\n1. SQLite\n2. Postgres"), "feat/cache")).toBe("waiting");
  expect(shownStatus(run("Stripe doit être connecté.\n\n[Sign in to Stripe](https://dashboard.stripe.com/stripecli/confirm_auth?t=abc)"), "feat/cache")).toBe("waiting");
});

// Not about replies: which worktrees an agent works in from its own checkout (the map shows it on them), in a real session's calls.
test("lastWorkIn finds the agent's last call working in a folder", () => {
  const line = (kind: LogLine["kind"], text: string, at: number, agent?: string): LogLine => ({ kind, text, at, agent });
  const app = "/home/me/Projects/Gitnetix";
  const lines = [
    line("run", `  Bash cd ${app} && git worktree add -b feat/team-templates ${app}.feat-team-templates release/0.39.0 && git worktree list`, 1),
    line("run", `  Bash cd ${app}.feat-phone-push-inbox && git status --short`, 2),
    line("dim", `  Read ${app}.feat-team-templates/src/App.tsx`, 3),
    line("agent", JSON.stringify({ description: "Live hosts", prompt: `Work in ${app}.feat-team-templates only.` }), 4, "a1"),
    line("dim", `  Edit ${app}.feat-phone-push-inbox/src/relay.ts`, 5, "a2"),
    line("ai", `✦ Next I look at ${app}.feat-live-more-hosts.`, 6),
  ];
  expect(lastWorkIn(lines, `${app}.feat-team-templates`)).toEqual({ by: "a1", at: 4 });
  expect(lastWorkIn(lines, `${app}.feat-phone-push-inbox`)).toEqual({ by: "a2", at: 5 });
  // Only named in a reply, or a longer folder name that starts the same: no work there.
  expect(lastWorkIn(lines, `${app}.feat-live-more-hosts`)).toBeNull();
  expect(lastWorkIn(lines, `${app}.feat-team`)).toBeNull();
  // Any worktree named after the project (the tab glows): the last call in one of them; the main checkout alone is not one.
  expect(lastWorkIn(lines, `${app}.`, true)).toEqual({ by: "a2", at: 5 });
  expect(lastWorkIn(lines.slice(0, 1).map((l) => ({ ...l, text: `  Bash cd ${app} && git status` })), `${app}.`, true)).toBeNull();
});

test("a subagent a usage limit stopped shows as limited, not failed", () => {
  const start = (id: string, description: string): LogLine => ({ kind: "agent", agent: id, text: JSON.stringify({ description, background: true }), at: 1 });
  const lines: LogLine[] = [
    start("a", "Art: monsters"),
    start("b", "Audio"),
    { kind: "task", agent: "a", text: "◷ Subagent stopped at the usage limit · Art: monsters", at: 2 },
    { kind: "task", agent: "b", text: "✕ Subagent failed · Audio", at: 3 },
  ];
  const state = (id: string) => subState(subagents(lines).get(id)!.b, false, []);
  expect([state("a"), state("b")]).toEqual(["limited", "failed"]);
});
