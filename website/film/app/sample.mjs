// What the sample shop's agents, trackers and hosts answer, in the film's language.
import { realpathSync } from "node:fs";
import { text } from "../env.mjs";
const NOW = Date.now(),
  iso = (min) => new Date(NOW - min * 60000).toISOString();
const cmd = (text) => ({ kind: "cmd", text, at: NOW }),
  dim = (t, agent) => ({ kind: "dim", text: `  ${t}`, at: NOW, ...(agent && { agent }) }),
  ai = (t) => ({ kind: "ai", text: `✦ ${t}`, at: NOW }),
  wait = { kind: "wait", text: "", at: NOW };
const E5 = ["low", "medium", "high", "xhigh", "max"];
const MODELS = {
  codex: [
    { id: "gpt-6.1-sol", label: "GPT-6.1-Sol", efforts: E5.slice(0, 4) },
    { id: "gpt-5.5", label: "GPT-5.5", efforts: E5.slice(0, 3) },
  ],
  copilot: [
    { id: "auto", label: "Auto", efforts: [] },
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", efforts: E5 },
    { id: "claude-haiku-4.5", label: "Claude Haiku 4.5", efforts: [] },
  ],
  gemini: [
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", efforts: E5.slice(0, 3) },
    { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)", efforts: [] },
  ],
  ollama: [
    { id: "qwen3-coder:30b", label: "qwen3-coder:30b", efforts: [] },
    { id: "gpt-oss:20b", label: "gpt-oss:20b", efforts: [] },
  ],
};
const CREW = [
  {
    branch: "feat/checkout",
    ask: "checkout",
    label: "Claude Code",
    ai: { provider: "claude", model: "claude-opus-5-6", effort: "xhigh", permission: "acceptEdits" },
  },
  { branch: "fix/tax-rounding", ask: "tax", label: "Codex", ai: { provider: "codex", model: "gpt-6.1-sol", effort: "high" } },
  { branch: "feat/dark-mode", ask: "dark", label: "Antigravity", ai: { provider: "gemini", model: "gemini-3.8-flash", effort: "medium" } },
  { branch: "feat/search", ask: "search", label: "Copilot", ai: { provider: "copilot", model: "gpt-5.6-sol", effort: "high" } },
  { branch: "perf/images", ask: "images", label: "Ollama", ai: { provider: "ollama", model: "qwen3-coder:30b", effort: "" } },
];
const SUBS = ["a4c1e7", "b82f03", "c59d6a"];
/** The sound an agent shares: four bells going up, as a WAV file. The film plays it too (score.py). */
function bells() {
  const rate = 24000,
    b = Buffer.alloc(44 + rate * 4);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  [16, 0x10001, rate, rate * 2, 0x100002].forEach((x, i) => b.writeUInt32LE(x, 16 + i * 4));
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  for (let i = 0; i < rate * 2; i++) {
    let y = 0;
    [698.5, 880, 1046.5, 1396.9].forEach((f, k) => {
      const t = i / rate - 0.05 - k * 0.2;
      if (t > 0)
        y +=
          (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) * Math.exp(-t / 0.08)) *
          Math.min(1, t / 0.003) *
          Math.exp(-t / (k < 3 ? 0.11 : 0.36));
    });
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, y * 0.55)) * 32000), 44 + i * 2);
  }
  return b;
}

/** The film's sample answers for project `pid`; the returned `at` holds what the shots change as they go. */
export function sample(pid, box) {
  const T = text("sample");
  const session = (c, o = {}) => ({
    id: `s-${c.branch.replace(/\W/g, "-")}`,
    projectId: pid,
    branch: c.branch,
    cwd: `${realpathSync(box)}/shop.${c.branch.replace(/\//g, "-")}`,
    worktree: true,
    status: "running",
    request: T.asks[c.ask],
    agentLabel: c.label,
    lines: [cmd(`$ ${c.ai.provider} · ${T.asks[c.ask]}`), dim("Read package.json")],
    startedAt: iso(12),
    updatedAt: iso(0),
    resumeId: "r",
    ai: c.ai,
    queued: [],
    limit: null,
    asks: [],
    tasks: [],
    ...o,
  });
  const at = { sessions: [], subs: false, rebase: null };
  const crew = (over = {}) => (at.sessions = CREW.map((c) => session(c, over[c.branch])));
  const ME = "Camille Roy";
  const tickets = T.tickets.map((x, i) => ({
    key: x.key,
    id: x.key,
    conn: "jira1",
    source: "jira",
    title: x.title,
    kind: x.kind,
    status: x.status,
    statusLabel: x.label,
    assignee: ME,
    mine: true,
    description: i ? "" : T.ticketText,
    criteria: i ? [] : T.criteria.map((text) => ({ text, done: false })),
    comments: i ? 0 : 2,
    url: `https://example.com/${x.key}`,
    whereLabel: "Jira · SHOP",
    place: "SHOP",
    labels: [],
    fixVersions: x.release ? [x.release] : [],
    priority: x.priority,
    release: x.release,
    branch: x.branch,
    branchProject: x.branch ? pid : null,
    priorityRank: { High: 1, Medium: 2, Low: 3 }[x.priority],
    sprint: "Sprint 24",
  }));
  const pr = (number, title, head, o = {}) => ({
    number,
    title,
    head,
    fork: false,
    base: "release/2.4.0",
    state: "open",
    author: "camille",
    mine: true,
    reviewRequested: false,
    updatedAt: iso(8 + (number % 7)),
    url: `https://example.com/pull/${number}`,
    ...o,
  });
  const prs = [pr(48, T.pr.title, "feat/checkout"), pr(47, T.pr.others[0], "feat/dark-mode", { state: "draft" }), pr(45, T.pr.others[1], "feat/search")];
  const mocks = {
    "config.get": async (_p, real) => {
      const c = await real();
      for (const k of ["claude", "codex", "copilot", "gemini", "ollama"]) c.ai.providers[k] = { ...(c.ai.providers[k] ?? {}), connected: true, method: "cli" };
      c.integrations.githubConnected = true;
      c.integrations.githubUser = "camille";
      c.integrations.jira = [{ id: "jira1", site: "example.atlassian.net", email: "camille@example.com", projects: ["SHOP"], repos: [], oauth: true }];
      return c;
    },
    "ai.catalog": async (_p, real) => {
      const c = await real();
      for (const p of c.providers)
        if (p.info.id !== "mistral" && p.info.id !== "other") {
          p.conf = { method: "cli", model: "" };
          p.status = { id: p.info.id, status: "connected", cliPath: "/usr/local/bin/x", cliBin: p.info.id === "gemini" ? "agy" : p.info.bin, hasKey: false };
        }
      c.defaultProvider = "claude";
      c.routing = { ...c.routing, agent: { provider: "claude", model: "claude-opus-5-6", effort: "xhigh", permission: "acceptEdits" } };
      return c;
    },
    "ai.models": async ({ id }, real) => MODELS[id] ?? (id === "claude" ? (await real()).filter((m) => !/5-5$/.test(m.id) || /haiku/.test(m.id)) : []),
    "ai.skills": { prefix: "/", skills: [] },
    "agents.list": () => at.sessions,
    "workspace.rebaseRuns": () => (at.rebase ? [at.rebase] : []),
    "workspace.overview": async (_p, real) => {
      const o = await real();
      o.branches = o.branches.filter((b) => at.subs || !b.name.startsWith("worktree-agent-"));
      for (const b of o.branches) {
        const s = at.sessions.find((x) => x.branch === b.name);
        b.running = s?.status === "running";
        b.waiting = s?.status === "waiting";
        if (b.name === "main") b.protected = true;
        const t = T.tickets.find((x) => x.branch === b.name);
        if (t) b.ticket = t.key;
      }
      return o;
    },
    "worktrees.list": async (_p, real) => {
      const l = await real();
      return at.subs ? l : l.filter((w) => !w.path.includes("/.claude/"));
    },
    "prs.list": { provider: "github", repo: { owner: "atelier", repo: "shop" }, items: prs, fork: null },
    "prs.get": async ({ number }) => ({
      ...prs.find((p) => p.number === number),
      body: number === 48 ? T.pr.body : "",
      conflict: false,
      mergeable: true,
      checks: [
        ["tests", "pass"],
        ["build", "pass"],
        ["lint", "pass"],
      ].map(([name, status]) => ({ name, status, url: null })),
      reviewers: [{ login: "malik", vote: "approve" }],
      baseSha: at.sha?.base ?? "",
      headSha: at.sha?.head ?? "",
      threads:
        number !== 48
          ? []
          : [
              {
                id: "t1",
                path: "src/checkout/Address.tsx",
                line: 2,
                old: false,
                outdated: false,
                resolved: false,
                resolvable: true,
                snippet: ["export function Address() {", "  const fill = usePostcode();"],
                comments: [{ id: "c1", databaseId: 1, author: "malik", body: T.pr.comment, createdAt: iso(35), reactions: [], canEdit: false, mine: false }],
                review: null,
              },
            ],
    }),
    "prs.picture": null,
    "prs.draftReply": { body: T.pr.reply, reply: T.pr.reply, text: T.pr.reply },
    "tickets.list": { sources: ["jira"], cycles: true, tickets, syncedAt: iso(0) },
    "tickets.get": ({ key }) => tickets.find((x) => x.key === key) ?? null,
    "tickets.statuses": T.statuses.map((name, i) => ({ id: String(i), name, status: ["todo", "progress", "review", "done"][i] })),
    "tickets.fields": {
      priorities: ["High", "Medium", "Low"].map((n) => ({ id: n, name: n })),
      types: ["Story", "Bug"].map((n) => ({ id: n, name: n })),
      labels: [],
      sprint: true,
      parent: true,
      estimate: true,
    },
    "tickets.assignees": [
      { id: "1", name: ME },
      { id: "2", name: "Malik Diallo" },
    ],
    "tickets.comments": [],
    "tickets.files": [],
    "tickets.places": [],
    "tickets.activity": { createdAt: iso(6 * 1440), createdBy: "Inès Laurent", statusAt: iso(300) },
    "tickets.check": { summary: "", criteria: T.criteria.map((criterion, i) => ({ criterion, status: i < 2 ? "met" : "partial", note: "" })) },
    "jira.versions": [{ id: "1", name: "2.4.0", released: false, archived: false }],
    "workspace.commitMessage": { message: T.commitMessage },
    "workspace.prepareCommitMessage": null,
    "notes.range": {
      from: "v2.3.1",
      to: "release/2.4.0",
      commits: 14,
      branches: 4,
      tickets: 4,
      items: [
        ["feat", 0, 48],
        ["feat", 2, 47],
        ["feat", 3, 45],
        ["fix", 1, 46],
      ].map(([kind, i, n]) => ({ id: `${n}abcdef0`, kind, title: T.tickets[i].title, pr: `#${n}`, commits: 3, tickets: [T.tickets[i].key] })),
    },
    "notes.generate": { markdown: T.notes, model: "claude-sonnet-5-6" },
    "analytics.weekly": () => {
      const monday = (k) => {
          const d = new Date(NOW);
          d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * k);
          return d.toISOString().slice(0, 10);
        },
        team = [ME, "Malik Diallo", "Inès Laurent"],
        counts = [4, 5, 4, 6, 5, 7, 6, 8, 9, 8, 11, 3];
      const weeks = counts.map((done, i) => ({
        start: monday(11 - i),
        done,
        points: done * 3,
        people: team.map((n, j) => [n, Math.max(0, Math.round(done * [0.5, 0.3, 0.2][j]))]),
      }));
      return {
        sources: ["jira"],
        weeks,
        points: true,
        errors: [],
        syncedAt: iso(0),
        tickets: T.done.flatMap((title, i) =>
          [0, 1].map((k) => ({
            key: `SHOP-${201 + i * 3 + k * 40}`,
            title,
            url: "https://example.com",
            source: "jira",
            place: "SHOP",
            kind: i % 3 ? "Story" : "Bug",
            labels: [],
            assignee: team[i % 3],
            doneAt: iso(1440 * (3 + (i % 5) + 7 * k)),
            created: iso(1440 * (8 + i)),
            points: 3,
            week: monday(1 + k),
            leadHours: 20 + i * 9,
          })),
        ),
      };
    },
    "analytics.ask": { answer: T.askStats.a },
    "dictation.transcribe": { text: T.dictation },
    "dictation.polish": { text: T.dictation },
    "account.status": { signedIn: false, server: "https://api.gitnetix.app" },
    "account.invitations": [],
    "account.computers": [],
    "phones.status": { on: false, connected: false, phones: [] },
    "app.newer": null,
    "branches.autoFetch": null,
    "branches.fetch": null,
    "usage.track": null,
    "team.activity": [],
    "agents.answer": null,
    "agents.message": null,
  };
  return { T, at, crew, mocks, L: { cmd, dim, ai, wait }, SUBS, iso, bells };
}
