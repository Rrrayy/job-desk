<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/v2-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/v2-banner-light.svg">
  <img src="assets/v2-banner-light.svg" alt="Job Desk v2" width="100%">
</picture>

**A job-search pipeline that treats applications as an event log. Eight job boards, zero dependencies, data stays on your machine.**

[Quick start](#quick-start) · [Sources](#seven-sources) · [Why events](#why-events-instead-of-a-status-field) · [Trade-offs](#trade-offs) · [MCP](#mcp) · [Limitations](#limitations)

[![CI](https://img.shields.io/github/actions/workflow/status/Rrrayy/job-desk/v2.yml?branch=main&style=flat-square&label=CI)](https://github.com/Rrrayy/job-desk/actions/workflows/v2.yml)
[![tests](https://img.shields.io/badge/tests-173%20passing-3ecf8e?style=flat-square)](#tests)
[![deps](https://img.shields.io/badge/dependencies-0-5b8cff?style=flat-square)](#zero-dependencies-is-a-choice)
[![license](https://img.shields.io/github/license/Rrrayy/job-desk?style=flat-square)](LICENSE)

</div>

<img src="assets/terminal.svg" alt="jobdesk CLI: scan eight sources, list the pool, local match, mark as applied" width="100%">

<sub>Real output (run on 2026-12-03): 1,974 postings across eight sources, 1,048 of them with full JD text. The animation only reveals lines; the numbers are untouched.</sub>

---

## What this is

After fifty applications you stop remembering which company needs a follow-up, which interview is today, which one has been silent for two weeks. Most tools solve **finding** jobs. The mistakes happen **after** you apply.

Job Desk models a job hunt as one event log per application: discovered → shortlisted → applied → screening → interviewing → offer. Current status, days of silence, funnel conversion and interview rounds are all **derived**, never stored as fields.

It does **not** apply for you, **does not** write your resume, and has **no** server.

```bash
git clone https://github.com/Rrrayy/job-desk && cd job-desk/v2
node bin/jobdesk.mjs scan          # crawl seven sources
node bin/jobdesk.mjs today         # what to do today
node bin/jobdesk.mjs serve         # local web UI on 127.0.0.1
```

No `npm install`. Node 22+, no build step, no front-end framework.

## Eight sources

| Source | Covers | Notes |
| :--- | :--- | :--- |
| Meituan careers | Internships | Public JSON API; `jobType=2` = intern |
| Beisen SaaS | Campus pages of many companies | **Multi-tenant**: add a company in `sources/tenants.json` only |
| Moka SaaS | Campus pages of many companies | Same; Moka has no internship channel |
| Kuaishou | Campus + intern | One endpoint, split by `positionNatureCode` |
| Xiaohongshu | Campus + intern | Detail pages are **real routes** — links open |
| Bilibili | Campus + intern | Needs csrf + lunar-id headers; `workTypeList` splits channels |
| Shixiseng | Internships | HTML + PUA glyph decoding, font parsed on every run |
| Zhilian (Zhaopin) | Campus + intern + entry-level | Embedded `__INITIAL_STATE__` in the search page; roles asking 3+ years are dropped locally |

Platform aggregators (BOSS Zhipin / Liepin / 51job / Nowcoder) cannot be fetched without logging in — evidence and the fallback are in [docs/PLATFORMS.md](v2/docs/PLATFORMS.md). Use `jobdesk import` for those.

Adding a source = one module exporting `fetchAll()` plus one line in `registry.mjs`. Adding a company = JSON only.

### Three cleaning rules

Common rot in Chinese campus job boards, all in `sources/common.mjs` and all tested:

- **Cohort**: postings titled `2026届` are dropped — in Dec 2026 the active cohort is 2027.
- **Staleness**: nothing updated in 270 days is dropped; `0001-01-01` placeholder dates are treated as "no signal", not "year 1".
- **Links**: see below.

### Link quality has three tiers — a homepage beats a fake deep link

| Case | Example | What we store |
| :--- | :--- | :--- |
| Detail page really opens | Xiaohongshu, Bilibili | The posting URL |
| SPA shell: a real id and a made-up id return **byte-identical** pages | Kuaishou, Beisen | The company's campus homepage |
| The API exposes no per-posting URL | Moka | Same |

The middle tier is the trap: HTTP 200, looks green, opens empty. **A homepage beats a fake entrance.**

## One full loop

```bash
jobdesk scan                      # crawl
jobdesk jobs --new                # only new postings
jobdesk match 3                   # local coverage: what's missing (no model)
jobdesk score 3                   # model verdict (optional, bring your own key)
jobdesk resume 3 --max 4          # pick evidence per JD -> md + printable html
jobdesk apply 3                   # mark applied; the applied date is derived
jobdesk follow <id>               # draft a follow-up after a week of silence
```

The split between `match` and `score` is deliberate:

- **match gives facts** — "this JD asks for 8 technologies, you cover 7, Kafka is missing". Deterministic, tens of milliseconds, same input → same output.
- **score gives judgement** — should you apply, why, what's missing. Needs a model, and it receives the match result first so it can't improvise.

Neither emits a bare score. "87% match" carries no information and cannot be argued with.

## Why events instead of a status field

This is the only design decision that really matters, and it is the root cause of a class of bugs in v1.

v1 stored `status` as an overwritable field. That inevitably produces:

- an `appliedAt` field that drifts free of the state machine → postings you merely *saw* get an applied date → "seen" is counted as "applied"
- a separately maintained `lastActivityAt` for silence → diverges from the real state
- a funnel computed from current status → overwritten history is lost forever

v2 stores three things: **what happened**, **when**, **which application**. Everything else is computed.

Hence one invariant, enforced in the model, the tests and the web UI health bar:

> **The applied date can only be produced by the transition into `applied`. There is no second entry point.**

In v2, "shortlisted but has an applied date" is not blocked — it cannot exist.

## Trade-offs

Every item has a cost; none of these are "best practice".

**Zero dependencies is a choice.** No runtime npm package, no build step. Cost: no React, no ORM, a hand-written 6 KB web client. Benefit: clone and run; it will still run in three years.

**JSONL instead of a database.** One event per line — readable, `git diff`-able, AI-readable, one corrupt line only costs one line. Cost: full scans are slower than SQL; past ~100k records this needs replacing.

**The job pool is not part of the event log.** "What is open right now" is overwritten daily; "what I did" is append-only. Mixing them makes the timeline unreadable.

**One network chokepoint.** Every request goes through `sources/net.mjs`. Cost: odd sources (Bilibili's csrf) build headers themselves. Benefit: auditing "what did this tool send" means reading one file.

**The glyph table is not a constant.** Shixiseng replaces digits and common characters with PUA code points rendered by `@font-face`. The intuitive fix — commit the mapping table — **is wrong**: the font URL carries a random parameter, so code point assignment changes per request. A committed table is only valid for the run that produced it; hard-decoding yields *stable mojibake that never errors*. So the font is fetched and parsed on every run (`sources/woff.mjs`), the committed table is only a fallback, and the log says so when the fallback is used.

**Failures must be loud.** One dead source doesn't fail the run, but the daily digest leads with "2 sources failed: …" — otherwise "no postings today" and "the crawler broke" look identical in a terminal.

## Tests

```bash
npm test          # = node --test "test/*.test.mjs"
```

**173 tests, 17 files, ~0.5 s.** No mocking framework, just `node:test`.

They cover the places where a bug is silent:

| Guarded | Example |
| :--- | :--- |
| State machine | every state has an exit except archived; every transition target is valid |
| Invariants | shortlisted never has an applied date; applied always does; later states never overwrite it |
| Event order | results are identical after sorting by `at` |
| Dangling refs | events pointing at unknown applications are ignored, not fatal |
| Dedupe | full-width vs half-width brackets are the same posting; cross-source merge keeps the better link |
| Partial scan | `scan --only` must not wipe the other sources |
| Glyph decoding | an entity followed by letters must not swallow them; missing glyphs must be counted and warned |
| MCP protocol | notifications get no reply; `id` is echoed; unknown method → `-32601` |
| Backups | tampering and deletion are detected; restore backs up the current state first |

`npm test` runs with `--test-isolation=none` (everything in one process, ~0.5 s). That also works in sandboxes that block `spawn` — the default command should be the one that works right after cloning. `npm run test:isolated` gives each file its own process, which catches cross-file contamination; CI runs both.

## Architecture

```
v2/
├─ core/         pure logic: zero IO, zero UI, zero deps
├─ sources/      eight sources + net.mjs (the only egress) + woff.mjs
├─ store/        the single source of truth: events / leads / health / backup
├─ bin/jobdesk.mjs  the only write entry point
├─ mcp/server.mjs   MCP over stdio
└─ web/          read-only view, no business logic
```

Three rules; breaking any of them degrades the structure:

1. `web/` has no business logic and never writes — it renders what `GET /api/state` returns.
2. Every write is "append one event" through the same `appendEvent`.
3. `core/` imports no IO — which is why it can be tested exhaustively with pure functions.

## MCP

```bash
node bin/jobdesk.mjs mcp      # stdio, JSON-RPC 2.0
```

Eight tools: `scan / jobs / match / score / resume / apply / today / add`. stdio transport means Claude Code, Codex, Cursor, Cline, Windsurf and any MCP client can connect — no vendor lock-in. Setup: [docs/MCP.md](v2/docs/MCP.md).

## Automation

```bash
jobdesk daily          # crawl + write data/digests/YYYY-MM-DD.md
jobdesk health         # per-source history: success rate, consecutive failures, latency
```

Health tracks **consecutive failures**, not "failed this round": an occasional 502 is normal, a streak is broken. Scheduling: [docs/DAILY.md](v2/docs/DAILY.md).

## Data and backups

Everything lives under `data/` and is git-ignored — **your profile and resumes never enter the repository**.

```bash
jobdesk backup                     # copy the tree + sha256 per file
jobdesk backups                    # list and verify
jobdesk restore <dir> --force      # restores; backs up the current state first
```

## Limitations

- **You still apply yourself.** No auto-apply: platform risk is uncontrollable and it is not the missing piece.
- **Half the JDs are automatic, half are pasted.** Kuaishou and Moka return full text; Beisen and page-based sources do not.
- **Crawlers are reverse-engineered and will break.** Breakage shows up as a streak in the health log, not as silence.
- **The silence threshold is empirical.** 7 days by default; `JOBDESK_SILENCE` overrides it.
- **The pool needs different storage past ~100k postings.** Today it is a full JSON file plus in-memory filtering.
- **The web UI is usable, not pretty.** Its job is to save you from memorising commands.

## History

Before Nov 2026 this repo was a single-file browser app (v1: `localStorage` + React, 1,506 tests). It accumulated a class of state-layer bugs whose root cause was "status stored as a field" — which is why v2 is a rewrite of the skeleton, not a patch.

The v1 code is not on the current branch. To look at it:

```bash
git checkout v1.0.0 -- app
```

v2 has not ported every v1 feature (kanban, calendar, resume templates and the browser extension are missing). Said plainly rather than glossed over.
## License

MIT. Data stays on your machine.

<div align="center">
<sub>Job Desk · MIT License</sub>
</div>