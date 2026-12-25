---
name: translate
description: "Rules for translating Gitnetix (app, engine messages, website) into French, German, Spanish, Japanese and Simplified Chinese: which Git terms stay English, the glossary, tone, punctuation, plurals, formats and layout checks. Use before translating, reviewing or fixing a translation, adding a language, or adding or changing text users see."
---

# Translating Gitnetix

English (`en`) is the source. The targets are French (`fr`), German (`de`), Spanish (`es`), Japanese (`ja`) and Simplified Chinese (`zh-Hans`). French goes first: the owner reads it and judges each batch before the others ship. Translate from the English, never from another translation. `TRANSLATION-PLAN.md` says what gets built and in which order.

The code: `t("English text", { name })` and `tn(count, "{n} branch", "{n} branches")` from `src/i18n`, catalogs in `src/i18n/<lang>.json` keyed by the English (a plural by its English "other" form, with one entry per plural form), and `bun run check:i18n`. The engine's messages users see go through `msg!("{branch} is checked out in {path}", branch, path = p.display())` (`crates/core/src/i18n.rs`), with catalogs in `crates/core/i18n/<lang>.json` in the same format; the window gets them in its language, logs keep the English. `msgn!(n, "{n} commit", "{n} commits", …)` counts like `tn()`, with the same catalog entries.

The website uses the same functions from `website/src/lib/t.ts`, never at module level: the language changes from page to page during the build. Its catalogs, `website/src/i18n/<lang>.json`, hold only the texts the app's catalogs lack. Preview a language with `SITE_LANGS=en,fr bun run build` in `website/`. The demo's made-up commit messages, branch names, pull request titles and code stay English; its tickets and agent chats are translated.

## Steps

1. Find where the text shows: the screen, the control (button, menu item, label, tooltip, dialog, error, toast, notification) and the room it has. Read the component, not only the string.
2. Look up every Git and product term in the glossary and use its form, even where another word reads better. For a term the glossary lacks, propose a row with the sources you checked and ask before using it.
3. Write what a developer who speaks the language expects in that place, at the length the place allows. Keep the meaning, not the English word order.
4. Keep every placeholder (`{branch}`, `{n}`), Markdown mark, code span, tag and line break. Move them where the grammar wants them.
5. Run `bun run check:i18n`, then look at the screen in that language. Text that doesn't fit gets shorter wording, never a smaller font or a cut.
6. Write doubts in the change description instead of guessing.

## Never translated

- Git commands, options and config as typed, in code font: `git rebase --continue`, `--force-with-lease`, `--soft`, `.gitignore`. The sentence around them is translated.
- Refs and objects: `main`, `origin`, `HEAD`, `release/1.4.0`, tag names, SHAs, file paths, URLs.
- Branch types and commit types: feat, fix, refactor, perf, style, test, docs, chore, ci, a11y, build, poc, release.
- Product, company and plan names: Gitnetix, Git, GitHub, GitLab, Bitbucket, Gitea, Azure DevOps, Jira, Trello, Asana, Linear, Claude Code, Codex, Copilot, Antigravity, Ollama, MCP, Stripe, Pro, Team. Theme names such as Tokyo Night or Rosé Pine.
- Text for AI agents and parsers: templates and prompts in `crates/core/src/templates.rs` (`{language}` sets the language AI writes in), `CHOICE_FORMAT` and its "Sign in" link text, the `[[TICKET]]` and `[[END]]` markers, RPC and MCP descriptions in `crates/core/src/rpc.rs`.
- Logs, git's own output (the engine runs git with `LC_ALL=C`), CHANGELOG, release notes and release pages.
- What users wrote: commit messages, branch names, ticket and pull request text, code.

## Git terms

Do commit, push, pull, merge, rebase, branch, stash, cherry-pick and checkout get translated? It depends on the language. Each answer follows what Git's own translation, the Pro Git book and VS Code do in that language (see Sources).

- French: partly, like Spanish, as the owner chose on 2026-12-11. Keep the commands people type as masculine nouns and act on them with "faire un" ("faire un push", "le stash"). Use French words for branch (branche), merge (fusionner, la fusion), tag (étiquette), repository (dépôt) and remote (distant). Git's French messages and the French Pro Git book translate almost every operation (pousser, tirer, récupérer, remiser, picorer, extraire), though Git writes "un commit" for the noun in 426 messages and "validation" in 106. VS Code's French keeps some English ("Faire un cherry-pick"), and Microsoft's terminology keeps commit and cherry-pick.
- German: no. Keep the English word as a German noun, with a capital and a gender (der Commit, die Commits), and German verbs made from it (committen, pushen, mergen). Git's German messages and the German Pro Git book do this, and VS Code and GitHub keep most of these terms too.
- Spanish: partly. Keep the operations (commit, push, pull, fetch, rebase, stash, cherry-pick, checkout) and act on them with "hacer" ("hacer push"). Git's own Spanish messages keep most of them. Use Spanish words for branch (rama), merge (fusionar), tag (etiqueta), remote (remoto) and repository (repositorio), as Git's Spanish messages and the Spanish Pro Git book do, except that Git keeps "tag". Don't take Microsoft's Spanish terms from VS Code (Insertar for push, Desproteger for checkout, Alijo for stash): they match no command people type.
- Japanese: no, but written in katakana (コミット, プッシュ, ブランチ), as VS Code and the Japanese Pro Git book do. Git has no Japanese translation.
- Simplified Chinese: yes. Use the glossary of Git's own Chinese translation (`po/zh_CN.po` in git/git), so the app says what `git` prints in Chinese: 提交, 推送, 拉取, 合并, 变基, 分支, 储藏, 拣选, 检出. VS Code's Chinese translates them all too, with a few other words (see the notes under the glossary).

A command itself stays English in code font in every language: "Führe `git rebase --continue` aus.", "运行 `git rebase --continue`。".

## Glossary

One form per term, used everywhere. † marks a choice a native reviewer still has to confirm: use it as written until then. Add a row before using a new term.

| English | French | German | Spanish | Japanese | Simplified Chinese |
|---|---|---|---|---|---|
| commit (noun) | le commit, les commits | der Commit, die Commits | el commit, los commits | コミット | 提交 |
| commit (verb, button) | faire un commit, "Faire un commit" | committen, "Committen" | hacer commit, "Hacer commit" | コミットする, "コミット" | 提交 |
| push | faire un push, le push | pushen, der Push | hacer push, el push | プッシュ | 推送 |
| force push | le push forcé | der Force-Push | el push forzado | 強制プッシュ | 强制推送 |
| pull | faire un pull, le pull | pullen, der Pull | hacer pull, el pull | プル | 拉取 |
| fetch | faire un fetch, le fetch | fetchen, der Fetch | hacer fetch, el fetch | フェッチ | 获取 |
| merge | fusionner, la fusion | mergen, der Merge | fusionar, la fusión | マージ | 合并 |
| merge conflict | le conflit de fusion | der Merge-Konflikt | el conflicto de fusión | マージの競合 | 合并冲突 |
| conflict | le conflit | der Konflikt | el conflicto | 競合 | 冲突 |
| side (of a conflict) | le côté † | die Seite † | el lado † | 片側, 両側 † | 一方, 双方 † |
| conflict marker | le marqueur de conflit | die Konfliktmarkierung | el marcador de conflicto | 競合マーカー | 冲突标记 |
| rebase | faire un rebase, le rebase | rebasen, der Rebase | hacer rebase, el rebase | リベース | 变基 |
| branch | la branche | der Branch, die Branches | la rama | ブランチ | 分支 |
| stash | faire un stash, le stash, les stashs | stashen, der Stash, die Stashes | guardar en el stash, el stash | スタッシュ | 储藏 |
| apply a stash | appliquer le stash | Stash anwenden | aplicar el stash | スタッシュを適用 | 应用储藏 |
| pop a stash | appliquer et supprimer le stash | Stash anwenden und löschen | aplicar y eliminar el stash | スタッシュをポップ | 弹出储藏 |
| drop a stash | supprimer le stash | Stash löschen | eliminar el stash | スタッシュを削除 | 删除储藏 |
| cherry-pick | faire un cherry-pick, le cherry-pick | cherry-picken, der Cherry-Pick | hacer cherry-pick, el cherry-pick | チェリーピック | 拣选 |
| check out | faire un checkout, le checkout (switching to a branch: basculer sur) | auschecken, der Checkout | hacer checkout, el checkout | チェックアウト | 检出 (switching to a branch: 切换到) |
| tag | l'étiquette, étiqueter | das Tag, die Tags, taggen | la etiqueta, etiquetar | タグ | 标签, 打标签 |
| repository | le dépôt | das Repository, die Repositorys | el repositorio | リポジトリ | 仓库 |
| remote | le dépôt distant | das Remote, Remote-Repository | el remoto | リモート | 远程仓库 |
| upstream | l'amont, la branche amont | der Upstream, Upstream-Branch | el upstream, rama upstream | アップストリーム | 上游, 上游分支 |
| pull request | la pull request, les pull requests † | der Pull Request, die Pull Requests | la pull request, las pull requests | プルリクエスト | 拉取请求 |
| fork | le fork, créer un fork † | der Fork, forken | el fork | フォーク | 复刻 |
| review (of a pull request) | la revue, relire; the Review button "Examiner", shared with a subagent's Review (owner's choice, 2026-12-12) | das Review, die Reviews; the Review button "Prüfen" | la revisión, revisar | レビュー | 评审 |
| reviewer | le relecteur | der Reviewer, die Reviewer | el revisor | レビュー担当者 | 评审人 |
| approve, approved | approuver, "A approuvé" | genehmigen, "Genehmigt" | aprobar, "Aprobó" | 承認, 承認済み | 批准, 已批准 |
| request changes | demander des modifications, "Modifications demandées" | Änderungen anfordern, "Änderungen angefordert" | solicitar cambios, "Cambios solicitados" | 変更をリクエスト, 変更をリクエスト済み | 请求更改, 已请求更改 |
| check (CI) | la vérification | der Check, die Checks | la comprobación | チェック | 检查 |
| conversation (a review thread), resolve it | la conversation, résoudre | die Unterhaltung, lösen | la conversación, resolver | 会話, 解決 | 对话, 解决 |
| suggest a change | suggérer une modification | Änderung vorschlagen | sugerir un cambio | 変更を提案 | 建议更改 |
| draft (a pull request's state) | le brouillon | der Entwurf | el borrador | ドラフト | 草稿 |
| draft (what AI writes) | rédiger | entwerfen | redactar | 下書き | 起草 |
| head commit (a pull request's last commit) | le dernier commit | der Head-Commit | el último commit | 最新コミット | 最新提交 |
| reaction (to a comment) | la réaction | die Reaktion | la reacción | リアクション | 表情回应 |
| clone | cloner | klonen | clonar | クローン | 克隆 |
| worktree (`git worktree`) | le worktree, les worktrees | der Worktree, die Worktrees | el worktree, los worktrees | ワークツリー | 工作树 |
| working directory, working tree | le répertoire de travail | das Arbeitsverzeichnis | el directorio de trabajo | 作業ディレクトリ | 工作目录 |
| stage, unstage | indexer, désindexer | stagen, unstagen | añadir al stage, quitar del stage | ステージ, ステージ解除 | 暂存, 取消暂存 |
| staging area | l'index | die Staging-Area | el área de stage | ステージングエリア | 暂存区 |
| discard changes | annuler les modifications | Änderungen verwerfen | descartar cambios | 変更を破棄 | 放弃更改 |
| hunk | la section | der Hunk † | el fragmento | ハンク | 块 |
| squash | faire un squash, le squash † | squashen, Squash-Merge | hacer squash | スカッシュ | 压缩, 压缩合并 |
| fast-forward | l'avance rapide | der Fast-Forward | fast-forward | 早送り | 快进 |
| HEAD, detached HEAD | HEAD, HEAD détachée | HEAD, losgelöster HEAD | HEAD, HEAD desacoplada | HEAD, デタッチされた HEAD | HEAD, 分离头指针 |
| reset | faire un reset, le reset | zurücksetzen | hacer reset | リセット | 重置 |
| reset modes soft, mixed, hard | soft, mixed, hard | soft, mixed, hard | soft, mixed, hard | soft, mixed, hard | soft, mixed, hard |
| undo (a deletion, a reset, a rebase) | annuler, l'annulation † | rückgängig machen, the Undo button "Rückgängig" † | deshacer † | 元に戻す † | 撤销 † |
| edit the last commit (`git commit --amend`) | modifier le dernier commit † | den letzten Commit bearbeiten † | editar el último commit † | 最新コミットを編集 † | 编辑最新提交 † |
| abort (a rebase, a merge) | abandonner | abbrechen | abortar | 中止 | 中止 |
| trunk (the branch map's root) | le tronc | der Trunk | el tronco | トランク | 主干 |
| parent branch | la branche parente | der Eltern-Branch | la rama padre | 親ブランチ | 父分支 |
| base (where a branch starts) | la base | die Basis | la base | ベース | 基础分支 |
| target (what a branch merges into) | cibler, la cible | das Ziel | apuntar a | ターゲット | 目标 |
| checked out (a branch's label) | active | ausgecheckt | actual | チェックアウト中 | 已检出 |
| ahead, behind | en avance, en retard | voraus, hinterher | por delante, por detrás | 先行, 遅れ | 领先, 落后 |
| falling behind | en retard | im Rückstand | rezagada | 遅れている | 落后 |
| shipped (released from a trunk) | livrée | ausgeliefert | lanzada | リリース済み | 已发布 |
| stacked (a branch on a branch) | empilée | gestapelt | apilada | スタック | 堆叠分支 |
| WIP, uncommitted changes | en cours, les modifications en cours | WIP, nicht committete Änderungen ("keine": "alles committet") | WIP, cambios sin commit | 未コミット, 未コミットの変更 | 未提交, 未提交的更改 |
| tip (a branch's last commit) | le dernier commit | die Spitze | la punta | 先端 | 最新提交 |
| reserved (the default branch, where agents don't work) | réservée | reserviert | reservada | {branch} では直接作業できません (予約済み reads as "booked") | 保留分支 |
| branch types (Feature, Fix, Chore…) | as in English | as in English | as in English | 機能, 修正, 性能, スタイル, テスト, 雑務, ビルド, the others as in English | 功能, 修复, 重构, 性能, 样式, 测试, 文档, 杂务, 无障碍, 构建 |
| revert | faire un revert, le revert | der Revert, reverten | revertir | リバート | 还原 |
| diff | le diff | der Diff | el diff | 差分 | 差异 |
| release | la release, les releases (owner's choice, 2026-12-12) | das Release, die Releases | la versión | リリース | 版本; to release: 发布 |
| release branch | la branche de release | der Release-Branch | la rama de versión | リリースブランチ | 发布分支 |
| release notes | les notes de version | die Release Notes | las notas de la versión | リリースノート | 发布说明 |
| changelog | le journal des modifications | das Changelog | el registro de cambios | 変更履歴 | 更新日志 |
| hotfix | le hotfix | der Hotfix | el hotfix | ホットフィックス | 热修复 |
| submodule | le sous-module | das Submodul | el submódulo | サブモジュール | 子模块 |
| pin (a submodule's commit) | épingler, le commit épinglé | pinnen, der Pin | fijar, el commit fijado | 固定する、固定コミット | 固定、固定提交 |
| track (a branch) | suivre, la branche suivie | verfolgen | seguir, la rama seguida | 追跡 | 跟踪 |
| docs (the page) | Docs, la doc | Docs, das Dokument | Docs, el documento | ドキュメント | 文档 |
| sync | synchroniser | synchronisieren | sincronizar | 同期 | 同步 |
| publish (a branch) | publier | veröffentlichen | publicar | 公開 † | 发布 |
| Workspace (the tab) | Espace de travail | Arbeitsbereich | área de trabajo | ワークスペース | 工作区 |
| Analytics (the tab) | Statistiques | Statistiken | Estadísticas | 分析 | 分析 |
| agent (AI) | l'agent | der Agent, die Agenten | el agente | エージェント | 智能体 |
| ticket | le ticket | das Ticket | el ticket | チケット | 工单 † |
| tracker (Jira, Linear, Trello, Asana, GitHub Issues) | l'outil de suivi | der Tracker | el gestor de tickets | チケット管理ツール | 跟踪工具 |
| a ticket's status | l'état | der Status | el estado | 状態 | 状态 |
| To do, In progress, In review, Ready to merge, Done (`ticket|Done`) | À faire, En cours, En revue, Prêt à fusionner, Terminé | Zu erledigen, In Arbeit, Im Review, Bereit zum Mergen, Fertig | Por hacer, En curso, En revisión, Listo para fusionar, Hecho | 未着手, 進行中, レビュー中, マージ可能, 完了 | 待办, 进行中, 评审中, 待合并, 已完成 |
| assignee, unassigned | le responsable, non assigné | zugewiesen an, nicht zugewiesen | el responsable, sin asignar | 担当者, 未割り当て | 负责人, 未分配 |
| priority, estimate, time left | la priorité, l'estimation, le temps restant | die Priorität, die Schätzung, die Restzeit | la prioridad, la estimación, el tiempo restante | 優先度, 見積もり, 残り時間 | 优先级, 预估时间, 剩余时间 |
| fix versions (Jira) | les versions corrigées | die Lösungsversionen | las versiones de corrección | 修正バージョン | 修复版本 |
| sprint, cycle (Linear) | le sprint, le cycle | der Sprint, der Zyklus | el sprint, el ciclo | スプリント, サイクル | 冲刺, 周期 |
| velocity, burndown, burn rate (sprint charts) | la vélocité, le burndown, le rythme | die Velocity, der Burndown, die Burn-Rate | la velocidad, el burndown, el ritmo de avance | ベロシティ, バーンダウン, 消化ペース | 速度, 燃尽图, 燃尽速率 |
| scope (of a sprint) | le périmètre | der Umfang | el alcance | スコープ | 范围 |
| committed, completed (sprint work) | engagé, terminé | zugesagt, erledigt | comprometido, completado | 計画, 完了 | 承诺, 已完成 |
| carried in from an earlier sprint, moved to a later one | repris, reporté | übernommen, verschoben | arrastrado, aplazado | 前から持ち越し, 次へ持ち越し | 转入, 顺延 |
| a sprint's verdict: On track, At risk, Behind; once closed Completed, Mostly done, Fell short | Dans les temps, À risque, En retard; Tout terminé, Presque terminé, Inachevé | Im Plan, Gefährdet, Im Verzug; Geschafft, Fast geschafft, Nicht geschafft | En plazo, En riesgo, Retrasado; Completado, Casi completado, Se quedó corto | 順調, リスクあり, 遅れ; 達成, ほぼ達成, 未達 | 进展顺利, 有风险, 落后; 已完成, 基本完成, 未达目标 |
| lead time (first commit to release, created to done) | le délai, le délai de traitement | die Durchlaufzeit | el tiempo de entrega | リードタイム | 前置时间 |
| story points, pts | les points, pts | die Punkte, Pkt. | los puntos, pts | ポイント | 故事点 |
| key figures | les chiffres clés | die Kennzahlen | las cifras clave | 主要指標 | 关键指标 |
| working day | le jour ouvré | der Arbeitstag | el día laborable | 営業日 | 工作日 |
| Weekly (the analytics view) | Par semaine | Wochen | Semanal | 週次 | 每周 |
| agent session | la session d'agent | die Agentensitzung | la sesión de agente | エージェントセッション | 智能体会话 |
| Needs you (worktrees filter) | À traiter | Aktion nötig | Te necesitan | 要対応 | 待你处理 |
| acceptance criteria; Met, Partly, Missing, Can't tell | les critères d'acceptation; Rempli, En partie, Non rempli, Indéterminé | die Akzeptanzkriterien | los criterios de aceptación | 受け入れ基準; 達成, 一部達成, 未対応, 判断不可 | 验收标准; 已满足, 部分满足, 未满足, 无法判断 |
| unplanned, triage | non planifié, trier | ungeplant, triagieren | sin planificar, clasificar | 未計画, トリアージ | 未计划, 分类 |
| ship (`verb|Ship`), hosted release | publier, la release sur l'hébergeur | ausliefern, das gehostete Release | lanzar, la versión en el servidor | 公開, ホスティング先のリリース | 发布, 托管平台版本 |
| issue (GitHub) | l'issue † | das Issue | la incidencia | Issue | 议题 |
| template (a prompt template) | le modèle de prompt | die Vorlage | la plantilla | テンプレート | 模板 |
| project | le projet | das Projekt | el proyecto | プロジェクト | 项目 |
| settings | Réglages | Einstellungen | Ajustes | 設定 | 设置 |
| sign in | se connecter | anmelden, "Anmelden" | iniciar sesión | サインイン | 登录 |
| disconnect (an account) | déconnecter | trennen | desconectar | 接続を解除 | 断开连接 |
| Git provider | le fournisseur Git | der Git-Anbieter | el proveedor de Git | Git プロバイダー | Git 服务商 |
| token | le jeton | das Token | el token | トークン | 令牌 |
| personal access token | le jeton d'accès personnel | das persönliche Zugriffstoken | el token de acceso personal | 個人用アクセストークン | 个人访问令牌 |
| API key | la clé d'API | der API-Schlüssel | la clave de API | API キー | API 密钥 |
| scope (of a token) | la portée | der Bereich | el ámbito | スコープ | 范围 |
| keychain | le trousseau | der Schlüsselbund | el llavero | キーチェーン | 钥匙串 |
| self-managed (GitLab) | auto-hébergé † | selbstverwaltet | autogestionado | セルフマネージド | 自托管 † |
| label (GitHub) | le libellé | das Label | la etiqueta | ラベル | 标签 |
| board, card (Trello) | le tableau, la carte | das Board, die Karte | el tablero, la tarjeta | ボード, カード | 看板, 卡片 |
| task (Asana) | la tâche | die Aufgabe | la tarea | タスク | 任务 |
| team (Linear) | l'équipe | das Team | el equipo | チーム | 团队 |
| companion API | l'API compagnon † | die Companion-API † | la API complementaria † | コンパニオン API | 配套 API † |
| pair (a device) | associer, l'appareil associé † | koppeln, das gekoppelte Gerät | emparejar, el dispositivo emparejado | ペアリング | 配对 |
| MCP server | le serveur MCP | der MCP-Server | el servidor MCP | MCP サーバー | MCP 服务器 |
| free-form agent (it runs on your own prompt) | l'agent à prompt libre | der Freiform-Agent | el agente de uso libre | 汎用エージェント | 通用智能体 |
| subagent | le sous-agent | der Subagent, die Subagenten | el subagente | サブエージェント | 子智能体 |
| usage limit | la limite d'utilisation | das Nutzungslimit | el límite de uso | 使用量の上限 | 用量上限 |
| effort (how hard an AI reasons) and its levels | l'effort : Faible, Moyen, Élevé, Très élevé, Max | der Aufwand: Niedrig, Mittel, Hoch, Sehr hoch, Max | el esfuerzo: Bajo, Medio, Alto, Muy alto, Máximo | 推論レベル: 低, 中, 高, 超高, 最大 † | 推理强度: 低, 中, 高, 超高, 最高 |
| permission modes: Bypass, Auto-approve, Accept edits, Use agent permissions | les autorisations : Contourner, Approuver automatiquement, Accepter les modifications, Utiliser les autorisations de l'agent | die Berechtigungen: Umgehen, Automatisch genehmigen, Änderungen annehmen, Agentenberechtigungen nutzen | los permisos: Omitir, Aprobar automáticamente, Aceptar ediciones, Usar los permisos del agente | 権限: バイパス, 自動承認, 編集を自動承認, エージェントの権限設定に従う | 权限: 绕过, 自动批准, 接受编辑, 使用智能体权限 |
| prompt | le prompt | der Prompt | el prompt | プロンプト | 提示词 |
| model (AI) | le modèle | das Modell | el modelo | モデル | 模型 |
| provider (AI) | le fournisseur | der Anbieter | el proveedor | プロバイダー | 服务商 |
| hook (Git) | le hook, les hooks | der Hook, die Hooks | el hook | フック | 钩子 |
| turn (an agent's) | le tour | die Runde | el turno | ターン | 轮 |
| step | l'étape | der Schritt | el paso | ステップ | 步 |
| background work | le travail en arrière-plan | die Hintergrundarbeit | el trabajo en segundo plano | バックグラウンドの作業 | 后台工作 |
| keyboard shortcut | le raccourci clavier | das Tastenkürzel | el atajo de teclado | キーボードショートカット | 键盘快捷键 |
| Search everywhere (⌘K) | Rechercher partout † | Überall suchen † | Buscar en todas partes † | すべてを検索 † | 全局搜索 † |
| Task routing (AI setup) | Répartition des tâches | Aufgabenzuweisung | Asignación de tareas | タスクの割り当て | 任务分配 |
| Logs (the page) | Journaux | Logs | Registros | ログ | 日志 |
| plan (Free, Pro, Team) | l'offre : Gratuite, Pro, Team | der Tarif: Kostenlos, Pro, Team | el plan: Gratis, Pro, Team | プラン: 無料, Pro, Team | 套餐：免费、Pro、Team |
| subscription, subscribe | l'abonnement, s'abonner | das Abo, abonnieren | la suscripción, suscribirse | サブスクリプション, 申し込む | 订阅 |
| billing, invoice | la facturation, la facture | die Abrechnung, die Rechnung | la facturación, la factura | 請求, 請求書 | 账单, 发票 |
| free trial | l'essai gratuit | die Testphase | la prueba gratuita | 無料トライアル | 免费试用 |
| renews (a subscription's next date) | Renouvellement | Verlängerung | Renovación | 次回更新日 | 下次续订 |
| cancel (a subscription) | résilier, la résiliation | kündigen, die Kündigung | cancelar, la cancelación | 解約 | 取消订阅 |
| seat (paid per person) | le siège | der Platz | el puesto | シート | 席位 |
| sign out | se déconnecter | abmelden | cerrar sesión | サインアウト | 退出登录 |
| enterprise (a shared project list) | l'entreprise | das Unternehmen | la empresa | エンタープライズ | 企业 |
| roles: Owner, Admin, Member, Viewer | Propriétaire, Admin, Membre, Lecteur | Inhaber, Admin, Mitglied, Leser | Propietario, Administrador, Miembro, Lector | オーナー, 管理者, メンバー, 閲覧者 | 所有者, 管理员, 成员, 查看者 |
| policies (an enterprise's) | les politiques | die Richtlinien | las políticas | ポリシー | 策略 |
| install (a Gitnetix install, noun) | l'installation | die Installation | la instalación | インストール環境 | 安装实例 |
| app start (usage stats) | le démarrage | der App-Start | el inicio | 起動 | 启动 |
| screen (of the app) | l'écran | die Ansicht | la pantalla | 画面 | 界面 |
| protected (a branch the git host protects) | protégée, la branche protégée | geschützt, der geschützte Branch | protegida, la rama protegida | 保護された、保護されたブランチ (label 保護) | 受保护、受保护的分支 |
| recovery key, account key | la clé de récupération, la clé du compte | der Wiederherstellungsschlüssel, der Kontoschlüssel | la clave de recuperación, la clave de la cuenta | 回復キー, アカウントキー | 恢复密钥, 账户密钥 |
| sign-in code (typed on GitHub or a tracker) | le code de connexion | der Anmeldecode | el código de inicio de sesión | サインインコード | 登录验证码 |
| code of an account key (two screens or people compare it) | le code | der Code | el código | コード | 校验码 |
| encrypted, encryption | chiffré, le chiffrement | verschlüsselt, die Verschlüsselung | cifrado, el cifrado | 暗号化 | 加密 |
| backup | la sauvegarde | das Backup | la copia de seguridad | バックアップ | 备份 |
| relay (Gitnetix's, between a phone and a computer) | le relais | das Relay | el relay | リレー | 中继 |
| live updates (webhooks through the relay) | l'actualisation en direct | die Live-Updates | las actualizaciones en tiempo real | ライブ更新 | 实时更新 |
| merge (profiles, not Git) | fusionner | zusammenführen | combinar | 統合 | 合并 |
| security log | le journal de sécurité | das Sicherheitsprotokoll | el registro de seguridad | セキュリティログ | 安全日志 |
| dev build | le build de développement | der Dev-Build | la compilación de desarrollo | 開発ビルド | 开发构建 |
| Update and restart | Mettre à jour et redémarrer | Aktualisieren und neu starten | Actualizar y reiniciar | アップデートして再起動 | 更新并重启 |
| commit graph | le graphe de commits | der Commit-Graph | el grafo de commits (gráfico is a chart) | コミットグラフ | 提交图 |
| coding agent | l'agent de code | der Coding-Agent | el agente de programación | コーディングエージェント | 编程智能体 |
| interactive rebase | le rebase interactif | der interaktive Rebase | el rebase interactivo | 対話的リベース | 交互式变基 |
| checkout (Stripe's payment page) | la page de paiement | der Bezahlvorgang | el pago | 決済ページ | 结账页面 |
| billing portal (Stripe) | le portail de facturation | das Abrechnungsportal | el portal de facturación | 請求ポータル † | 账单管理页面 † |
| headless (server) | sans fenêtre | Headless- | sin interfaz | ヘッドレス | 无界面 |
| Highest, High, Medium, Low (`priority|`) | Très élevée, Élevée, Moyenne, Faible | Höchste, Hoch, Mittel, Niedrig † | Más alta, Alta, Media, Baja | 最高, 高, 中, 低 | 最高, 高, 中, 低 |
| Doing (Trello), Won't Do (Jira) | En cours, Ne sera pas fait | In Bearbeitung, Wird nicht erledigt † | En proceso, No se hará † | 作業中, 対応しない † | 进行中, 不予处理 † |
| a branch's box on the map | la case | die Kachel | el recuadro | 枠 | 方框 |
| notarized, Open Anyway (macOS) | notarisé, Ouvrir quand même | notarisiert, Dennoch öffnen | notarizado, Abrir igualmente | Apple の公証, このまま開く | Apple 公证, 仍要打开 |

Notes on the choices:

- Chinese has a word for the workspace and another for the working directory on purpose: 工作区 is the Workspace tab, as in VS Code, so the working directory takes 工作目录 from the Chinese Pro Git book. 工作树 stays for `git worktree`.
- German "das Tag" keeps a Git tag apart from "der Tag" (the day), as the German Git translators' guidelines do.
- Spanish follows GitHub's Spanish docs for "la pull request" (feminine) and "incidencia".
- French "HEAD" is feminine ("HEAD détachée"), as in Git's French messages and the French Pro Git book. "Stage" takes Git's "indexer", not VS Code's "Mettre en attente", and a hunk is a "section", as in Git.
- Where Git's Chinese glossary and VS Code disagree (检出 or 签出, 拣选 or 挑拣, 标签 or 标记, 获取 or 抓取), the table follows Git.
- Jira and Linear call their items issues. Gitnetix shows them as tickets, so they take the ticket row. GitHub issues keep the issue row.
- A GitHub label is a "libellé" in French: "étiquette" is a Git tag.
- An Asana or Linear workspace takes the Workspace row.
- Scope and permission names (`read:user`, api, Pull requests, Contents) and the menus of someone's own GitLab or Gitea server ("Edit profile › Applications") stay English: that server may run in another language.
- Reset modes stay English (soft, mixed, hard): they are git's option names, and some texts show the option as git takes it.
- Japanese names a branch by its type and ブランチ in titles and buttons (修正ブランチを作成): 修正を作成 says the fix itself gets created.
- Branch type labels sit six to a row in the new branch dialog: keep them about as short as the English, or keep the English.
- French keeps "hook", as most French developers say it, rather than Git's "crochet": the owner chose it on 2026-12-12. A template is a "modèle de prompt", never a bare "modèle", which is an AI model.
- Japanese counts searches with 回 and uses ステップ and ターン as their own units †. Japanese effort levels follow Claude Code's Japanese docs in meaning, not in their Latin letters.
- A word that is both a progress state and a heading ("Merging" while a merge runs, "Merging" over the merge settings) takes a context on the heading: `section|Merging`.
- A pull request's state takes `pr|` (`pr|Draft` on the branch map), the pull requests list's groups and filters take `prs|` (`prs|Draft` can be plural: "Brouillons"), and a check's state takes `check|`.
- Analytics adds `sprint|` (a sprint's dates, tag, state and verdict, and `sprint|S{n}`, its short name on chart axes), `unit|` (the unit a chart counts in), `work|left`, `week|` and `weeks|`, and `ticket|Key` and `ticket|Where` for the CSV columns. `{a}, {b}` joins counts in a list: Japanese writes 、 and Chinese ，. A sprint's scope is not a token's scope: they take different rows.
- The Ask AI panels' suggested questions are sent to the AI as the question, and it answers in the question's language: translate them as questions a person would type. CSV column headers follow the table views; keep "(h)" as your language writes a unit.
- The account pages put a feature's state next to its title and take a context for it: `encryption|On`, `sync|On`, `phone|On`, `phone|Off`, `live|Off`, `live|Connected`. `plan|Free` agrees with the language's word for plan (French "Gratuite", for "l'offre"); Pro and Team stay as written. Security log events take `log|` (`log|Signed in`, `log|Joined`, `log|Left`) and read as a log's past participles ("Installation approuvée").
- Spanish "equipo" is a computer in this catalog, so an enterprise's people are "tus compañeros" and its projects "proyectos de la empresa".
- A stash's menu (320px at most) puts a hint beside each action: `menu|Pop onto {branch}` with "then drop it" and "Apply onto {branch}" with "keep it". Where "pop" takes two verbs, the menu row says only "apply" and the hint says what happens to the stash: "Appliquer sur {branch}" with "stash supprimé" or "stash conservé", "Auf {branch} anwenden" with "Stash gelöscht" or "Stash behalten". The button under the list keeps the full "Pop onto {branch}".
- `log level|Error` and `log level|Info` fill a 48px column on the logs page: keep them to one short word.
- Usage stats counts installs: `installs|New` and `installs|Returning` agree with your word for install (French "Nouvelles", "Déjà vues"), and `chart|new`, `chart|returning`, `chart|starts`, `chart|errors` are the lowercase word after a number in a chart's tooltip. Its chart buttons and legend keep their width, so keep them short.
- Engine messages (`msg!` in `crates/core`, catalogs in `crates/core/i18n/<lang>.json`) are errors, toasts and phone notifications the window or phone shows. A short entry like "branch created" or "session expired" fills another message's placeholder ("The {moment} hook failed", "(sign in again: {why})"): write it to read there. An `Error::Invalid`, `Refused`, `WouldOverwrite` or `Upgrade` message shows alone: start it with a capital, even where the English starts in lowercase after its "invalid input: " prefix. A `NotFound`, `NotConnected` or `Unsupported` message follows your "not found: {what}", "not connected: {what}" or "unsupported: {what}". Their placeholders can hold git's or a server's English output, or a git operation's English name (`{op}`): word the sentence so it reads with an English value.

## French

- Address the user as "vous", never "tu". Microsoft's French guide says to "always use the masculine singular form of vous", and Git's French messages (260 strings) and VS Code (84) use "vous" with no "tu" anywhere.
- Buttons and menu items take the infinitive: "Supprimer la branche", "Annuler les modifications". Never the imperative ("Supprimez"). Git's French messages and VS Code do this; the OQLF accepts either as long as one is used throughout.
- A no-break space (U+00A0) before ":" and inside « », and a narrow no-break space (U+202F) before ";", "!" and "?": "Supprimer {branch} ?". France's typographic rules do this, and the OQLF accepts it for Quebec, where a thin space or none goes before ; ! ?. Microsoft's guide puts a no-break space before all four.
- Quotation marks « … », with no-break spaces inside.
- Capitals keep their accents: État, À jour, Échap. The OQLF and the Académie française require it.
- Sentence case. Languages, months and days in lowercase.
- "Pushed" as an adjective or a passive: "déjà sur origin", "pas encore sur origin", "jamais envoyé sur origin", never "a fait l'objet d'un push".
- "From there", "on it" and "sign in there" name the place ("dans l'app", "depuis cette branche", "Ouvrez-y Gitnetix"), never "là-bas" or "dedans".
- "Cliquez sur" for a button on a computer, "appuyez sur" for a key or a phone's button. The website says "l'app", the app says "l'application".
- Participles and adjectives agree with the noun: "2 branches supprimées", "3 commits copiés". English Git nouns are masculine (le commit, le push, le stash), except "la pull request".
- The plural "one" form also takes 0 ("0 branche"), so it always keeps `{n}`.
- Keys on Windows and Linux: Ctrl, Maj (Ctrl+Maj+A), Alt, Suppr, Entrée, Échap, Retour arrière. macOS symbols stay.
- A button right under a CHANGELOG.md title can say "le journal" alone ("Ajouter au journal"): "journal des modifications" is too long there.
- A link to an English-only page of the website says so: "Toutes les releases (en anglais)".
- Dates, times and numbers come from `Intl`, which writes "14:32" and a narrow space between thousands. Don't write "14 h 32" by hand.

## German

- Address the user as "du", lowercase, and never mix it with "Sie". Microsoft, VS Code and Git's German messages use "Sie"; Apple and GitHub's docs use "du", which matches Gitnetix's direct English.
- Buttons and menu items take the infinitive, object first: "Branch löschen", "Änderungen verwerfen", "Committen". Never the imperative ("Lösche").
- A pronoun after two nouns of the same gender points at the last one: "Wende ihn an und lösche ihn" after "Stash auf {branch}" tells the user to delete the branch. Repeat the noun ("den Stash").
- Nouns take a capital, English ones too: der Commit, die Branches. Verbs made from English stay lowercase: committen, gepusht, gemergt, ausgecheckt, gestasht. Rebase, cherry-pick and fetch have no settled participle: use the noun ("Rebase abgeschlossen").
- A new English noun takes the gender its form suggests, else the gender of its German equivalent, else the most common one. Its plural adds -s (Clients), -y becomes -ys (Proxys, Repositorys), and words in -er don't change (Server). This is Microsoft's rule.
- "Pull Request" alone is two words. In a compound every part takes a hyphen, and so do compounds mixing English and German: Pull-Request-Titel, Merge-Konflikt, Remote-Repository, Release-Branch, Commit-Nachricht.
- Quotation marks „…“.
- Keys on Windows and Linux: Strg, Umschalt, Alt, Entf, Eingabe. macOS symbols stay.
- Prefer the shorter word when two say the same thing. Don't abbreviate to make text fit.

## Spanish

- One neutral Spanish for Spain and Latin America, like Microsoft's neutral Spanish: "ustedes", never "vosotros", and words understood everywhere: "archivo", not "fichero"; "equipo", not "ordenador" or "computadora".
- Address the user as "tú", as Microsoft's Spanish guides and Git's Spanish messages do. VS Code uses "usted".
- Buttons and menu items take the infinitive: "Eliminar rama", "Hacer push". Never the imperative ("Elimina").
- Questions and exclamations open with ¿ and ¡: "¿Eliminar la rama {branch}?".
- Sentence case. Languages, months and days in lowercase.
- Adjectives and participles agree with the noun: "rama eliminada", "commit eliminado". English Git nouns are masculine (el commit, el push, el rebase), except "la pull request".
- Quotation marks «…».
- Keys on Windows and Linux: Ctrl, Mayús (Ctrl+Mayús+A), Alt, Supr, Intro, Retroceso. macOS symbols stay.

## Japanese

- Sentences take the polite form (です, ます): messages, descriptions, confirmations, errors. Buttons, labels, menu items, tabs and headings are short noun phrases without です, ます or 。: "ブランチを削除", "変更を破棄". Check boxes and options take the plain form: "起動時に開く".
- Japanese text takes full-width punctuation and brackets: 、。「」（）？！. Names of screens and buttons in a sentence go in 「」: 「設定」. Code and Latin text keep half-width.
- A half-width space between Japanese and Latin letters or numbers, none next to 、 or 。 or inside brackets: "main ブランチ", "3 件のコミット". Microsoft, VS Code and GitHub's Japanese docs put this space; the JTF style guide and Apple don't. Gitnetix puts it because its text mixes Japanese with branch names, paths and product names.
- The final long vowel mark follows Microsoft: kept in words from -er, -or and -ar (ユーザー, サーバー, フォルダー, エディター), dropped in other words of four characters or more (メモリ, ディレクトリ, リポジトリ). Katakana compounds join without a space: リモートリポジトリ, プルリクエスト.
- No plural forms. Counts take a counter: 件 for commits, changes, tickets and comments ("{n} 件のコミット"), 人 for people and 行 for lines †. Ask the reviewer before using another counter.
- Keys keep their English names: Ctrl, Shift, Alt, Enter.
- No italics: emphasis uses weight.

## Simplified Chinese

- Address the user as 你, never 您, and leave the pronoun out when the sentence works without it. Microsoft, Apple and VS Code do this; Git's Chinese messages use 您.
- Chinese text takes full-width punctuation: ，。：；？！（）“”. Lists inside a sentence use 、. Code and Latin text keep half-width.
- A half-width space between Chinese and Latin letters or numbers, and between a number and its unit except ° and %: "推送到 origin", "3 个分支", "740 MB". No space next to full-width punctuation.
- No plural forms. Counts take a measure word: 个 for most things ("{n} 个分支", "{n} 个提交", "{n} 个文件"), 条 for comments, messages and log lines.
- Menu items that open a dialog keep the English "…". Ellipses in sentences are "……".
- Keys keep their English names: Ctrl, Shift, Alt, Enter.
- No italics: emphasis uses weight.

## Writing English that translates

For whoever writes or changes English interface text:

- One `t()` per whole sentence. Never join translated pieces: `"Finish or abort the " + op + " first"` can't follow German case or Spanish gender. Write one string per case, such as `t("Finish or abort the rebase first")`.
- A sentence with code font or a link inside goes through `tx()`, the node in a placeholder: `tx("Install {bin} to use it", { bin: <span className="mono">{bin}</span> })`.
- Placeholders are named and hold names, numbers or paths, never a translated word.
- Counts go through `tn()`, even when the English reads fine. Never `n === 1 ? …` or "(s)". Plural forms per language: French one (0 and 1) and other, where many is only for exact millions and falls back to other; German one and other; Spanish one, many and other, where many is only for exact millions and falls back to other; Japanese and Chinese other only.
- An English word with two meanings gets a context: `t("stash|Drop")` and `t("files|Drop")`, `t("verb|Commit")` and `t("noun|Commit")`.
- No text in images or SVG. No casing in code (`toUpperCase()`): German nouns need their capital.
- Don't size a control to its English text.
- `t()` and `tn()` run while the component renders, never at module level: there they run before the language loads and stay English. A module-level list of labels becomes a function. A component in `memo()` that shows text calls `useLang()`, so it re-renders when the language changes.
- `tn()`'s count holds no quotes: compute it in a variable first, so `check:i18n` can read the call.
- Git output goes on its own line or in a code block, never inside a translated sentence.
- An engine error users see takes `msg!`, not `format!`, with named values, and one template per case: never a value that holds an English word ("submodule" or "submodules", "it" or "each"). One name per value: two branches in one message take two names (`{rebased}` and `{branch}`). A count takes `msgn!`, never an English trick ("commit{s}", `if n == 1`). A word that changes with the language goes in as its own message with `.with("name", msg!("…"))`, when its grammar doesn't change the sentence; otherwise one template per case (one per Git operation: French says "un rebase" but "une fusion").

## Formats

- Dates, times, numbers, lists and relative times come from `Intl` in the interface language, never by hand: `num()`, `list()` and `locale()` in `src/i18n`, `ago()` in `src/lib/format.ts`. All four languages use 24-hour time, and `Intl` gives it.
- File sizes go through `bytes()` in `src/lib/format.ts`: the number comes from `Intl` and the unit from the catalog ("{n} KB" is "{n} ko" in French), since `Intl` writes "512 byte" in English.
- Prices stay in US dollars: `Intl.NumberFormat(lang, { style: "currency", currency: "USD" })`.
- Sorting by name uses `Intl.Collator(lang)`.
- Don't end a sentence on a placeholder that can end with an abbreviation's period: a short date (French "déc.", German "Dez."), an amount (German "16 Pkt.") or a relative time from `ago()` (German "vor 5 Min.", "vor 2 Std.") doubles the sentence's own period. Put another word last, or have the code write the date in full, as the sprint forecast does.
- A language is named in its own language, without a flag: Français, Deutsch, Español, 日本語, 简体中文. Flags stand for countries, not languages.

## Layout and type

- Leave room. IBM plans, over the English length, +100 to 200% up to 10 characters, +80 to 100% for 11 to 20, +60 to 80% for 21 to 30, +40 to 60% for 31 to 50, +31 to 40% for 51 to 70 and +30% beyond. Microsoft allows 30% for German in dialogs. Japanese and Chinese use fewer characters, each about two Latin letters wide and taller.
- The page's `lang` matches its text. It picks the Japanese or Chinese shape of the same character, hyphenation and the screen reader voice. A block in another language, such as an English git message on a Japanese screen, gets its own `lang`.
- Japanese and Chinese text: no letter-spacing, 12px at least, no italic.
- Never cut a translated label with an ellipsis where the English isn't cut. Reword it.

## Before you finish

- `bun run check:i18n` passes.
- The screens you changed, screenshotted in each language, show no English left and nothing cut or overlapping.
- Every Git and product term matches the glossary.
- The change description lists new glossary rows and † choices for the native reviewer.

## Sources

- Git's own translations, `po/` in git/git: https://github.com/git/git/tree/master/po. `zh_CN.po` and `fr.po` open with their glossaries; `de.po` and `es.po` show the German and Spanish wording; there is no Japanese. `po/AGENTS.md` says: "Do not translate code, paths, commands, brands, or proper nouns".
- Pro Git: https://git-scm.com/book/fr/v2, https://git-scm.com/book/de/v2, https://git-scm.com/book/es/v2, https://git-scm.com/book/ja/v2, https://git-scm.com/book/zh/v2
- GitLab's translations, `locale/<lang>/gitlab.po`, for review, ticket and sign-in words in the five languages: https://gitlab.com/gitlab-org/gitlab/-/tree/master/locale
- VS Code language packs, `vscode.git.i18n.json`: https://github.com/microsoft/vscode-loc
- GitHub's glossary, used for tone and spacing only, since its pages say they may be machine translated: https://docs.github.com/de/get-started/learning-about-github/github-glossary (also `/es/`, `/ja/`, `/zh/`)
- German Git translators' guidelines: https://github.com/ruester/git-po-de/wiki/Translation-Guidelines
- Microsoft localization style guides: French https://aka.ms/french-france-styleguide, German https://aka.ms/german-styleguide, Spanish https://aka.ms/spanish-spain-styleguide, https://aka.ms/spanish-mexico-styleguide and https://aka.ms/spanish-neutral-styleguide, Japanese https://aka.ms/japanese-styleguide, Simplified Chinese https://aka.ms/chinese-simplified-styleguide
- Microsoft terminology, with Git entries in French: https://download.microsoft.com/download/b/2/d/b2db7a7c-8d33-47f3-b2c1-ee5e6445cf45/MicrosoftTermCollection.zip
- French spacing and accented capitals: OQLF https://vitrinelinguistique.oqlf.gouv.qc.ca/22039/la-typographie/espacement/espacement-avant-et-apres-les-signes-de-ponctuation-et-les-symboles and https://vitrinelinguistique.oqlf.gouv.qc.ca/21438/la-typographie/majuscules/regles-generales-demploi-de-la-majuscule/accents-tremas-et-cedilles-aux-lettres-majuscules, French Wikipedia https://fr.wikipedia.org/wiki/Espace_fine_insécable
- JTF Japanese style guide: https://www.jtf.jp/pdf/jtf_style_guide.pdf
- Chinese copywriting guidelines: https://github.com/sparanoid/chinese-copywriting-guidelines/blob/master/README.zh-Hans.md
- W3C layout requirements: Japanese https://www.w3.org/TR/jlreq/, Chinese https://www.w3.org/TR/clreq/
- Text expansion: IBM https://www.ibm.com/support/knowledgecenter/en/ssw_ibm_i_72/nls/rbagstextdatatransdesign.htm, W3C https://www.w3.org/International/articles/article-text-size
- Flags and language names: https://www.w3.org/International/questions/qa-link-lang
