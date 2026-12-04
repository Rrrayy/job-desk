<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/v2-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/v2-banner-light.svg">
  <img src="assets/v2-banner-light.svg" alt="Job Desk" width="100%">
</picture>

**A job search with a ledger: 3,000+ postings from 11 boards, applications as an event log, a résumé archive, and AI that has to pass an independent review. Zero dependencies, no account, data stays on your machine.**

[Quick start](#quick-start) · [Screenshots](#screenshots) · [How it works](#how-it-works) · [AI setup](#ai-setup-byok) · [Privacy](#privacy) · [Limitations](#limitations)

[![CI](https://img.shields.io/github/actions/workflow/status/Rrrayy/job-desk/v2.yml?branch=main&style=flat-square&label=CI)](https://github.com/Rrrayy/job-desk/actions/workflows/v2.yml)
[![tests](https://img.shields.io/badge/tests-468%20passing-3ecf8e?style=flat-square)](#tests)
[![deps](https://img.shields.io/badge/dependencies-0-5b8cff?style=flat-square)](#zero-dependencies-is-a-choice)
[![license](https://img.shields.io/github/license/Rrrayy/job-desk?style=flat-square)](LICENSE)

</div>

## What this is

After applying to fifty places, nobody remembers who to chase, whose interview is today, or who has gone quiet for two weeks. Most tools solve *finding* jobs. What actually goes wrong is **the ledger after you apply**.

Job Desk splits a job search into one event log: every application is a sequence of events (discovered → want to apply → applied → assessment → interview → result). Current status, days of silence, funnel conversion, interview rounds — **all derived from events**, never stored as separate fields.

It does **not** apply for you, does **not** invent résumé content, and has **no server**.

Version 3.0 connects three things:

1. **Job pool** — 11 boards aggregated automatically, filtered by role family, graduation year, city
2. **Application ledger** — every application is an event stream; status, silence, funnel all computed
3. **Résumé archive** — up to 5 résumés, import md/html/docx/pdf, edit, export PDF/Word

Where judgement is needed (is this posting worth it, what should the résumé prove), a model you configure does the work — **with your own key** — and its conclusions have to survive an **independent review** that hunts for invented claims and overreach.

## Screenshots

All screenshots use fictional demo data (`jobdesk demo`), never a real person's records.

| Today — what to act on | Job pool with filters |
|---|---|
| ![today](docs/screenshots/today.png) | ![jobs](docs/screenshots/jobs.png) |

| Board — applications as event streams | Résumé archive — edit and export |
|---|---|
| ![board](docs/screenshots/board.png) | ![resume](docs/screenshots/resume.png) |

## Quick start

```bash
git clone https://github.com/Rrrayy/job-desk && cd job-desk/v2
node bin/jobdesk.mjs scan      # aggregate 11 boards
node bin/jobdesk.mjs today     # what to do today
node bin/jobdesk.mjs serve     # local web UI on 127.0.0.1
```

No `npm install`. Node 22+. No build step, no front-end framework.

Windows users who do not want a terminal: download the zip from [Releases](https://github.com/Rrrayy/job-desk/releases), unzip, double-click `jobdesk.cmd`. A signed, unmodified `node.exe` ships inside.

## How it works

```
sources/*.mjs  →  normalize  →  dedupe  →  data/leads/latest.json  →  web UI / CLI / MCP
   (11 boards)                   (by key)        (+ jd.json)              ↓
                                                    events.jsonl  ←──── you mark what you did
                                                         ↓
                                              fold() → today / board / funnel / daily
```

**Why an event log instead of a `status` field:** a status field can only hold "where I am now". It cannot answer "how long has this been silent", "how many applications turned into interviews", or "did I actually apply before the deadline". A fold over events answers all of them, and it never disagrees with itself — there is exactly one place that decides what "applied" means.

**One invariant worth stating:** an application date can only be produced by entering `applied`. Nothing else may set it. `jobdesk check` verifies this after every mutation.

## AI setup (BYOK)

Sidebar → **Settings** → pick a provider, paste your key, save, hit **Test connection**.

- The model runs on **your** key. Usage is billed to **your** account. This tool does not provide, proxy, or upload keys.
- The key is written only to `data/ai.json` on your machine. The API only ever returns a masked value (`sk-a…1234`).
- Two-stage review: after a draft is produced, a **separate context** audits it and reports (a) claims with no support in the JD or your profile, (b) wording that overstates the evidence, (c) requirements the draft missed.
- Nothing is required for the core: scanning, filtering, ledger, résumé generation, ATS checks all work offline.

```bash
jobdesk ai --preset deepseek --key sk-xxxx   # same config from the CLI
```

## Privacy

- All data lives in `./data/`. No account, no sync, no telemetry.
- `data/` is git-ignored, and `npm run audit:secrets` fails CI if personal data or keys are ever committed.
- Résumé imports stay local; PDF/docx parsing happens in-process.
- AI requests go **directly** from your machine to the endpoint you configured — never through a third party.
- `jobdesk bundle` packs everything into one file for moving machines. It **excludes the API key by default** (`--with-key` to include it).

## What it does and does not do

| Does | Does not |
|---|---|
| Aggregate 11 boards, dedupe, drop stale postings | Auto-apply or auto-fill forms |
| Track applications as an event log | Upload your data anywhere |
| Generate résumés per role family from your profile | Fabricate experience you do not have |
| Import md/html/docx/pdf → edit → export PDF/Word | Guarantee pixel-perfect docx fidelity |
| Explain *why* a posting is a bad fit | Score jobs with a fake percentage |
| Audit AI output with a second context | Replace your judgement |

## Zero dependencies is a choice

No `node_modules` in production. `node:http`, `node:zlib`, and the standard library only — including a hand-written zip reader/writer (for docx and data bundles) and a PDF text extractor (CID + ToUnicode CMap) so Chinese résumés can be imported without any native module.

The trade-off: no plugin ecosystem, and features take longer to build. In exchange, the whole thing is auditable, starts instantly, and will still run in five years.

## Tests

```bash
cd v2
npm test              # 468 tests
npm run audit:secrets # no keys or personal data in tracked files
npm run audit:overflow # real-browser layout overflow check (needs Edge/Chrome)
npm run verify        # all of the above
```

Tests cover the event fold, source parsers against recorded fixtures, the HTTP API, the DOM client (through a browser-accurate shim), docx/PDF round-trips, and the résumé store's limits.

## Limitations

- **PDF import needs a text layer.** Scanned PDFs (images) are rejected with a clear message instead of silently producing an empty résumé.
- **PDF export needs Edge or Chrome** on the machine (it uses the browser's print engine). Word/HTML/Markdown export have no such dependency.
- **docx export is content-equivalent**, not pixel-identical: headings, paragraphs, lists.
- **Multi-column PDFs** may import in a jumbled order.
- **Boards change.** When a site redesigns, its source breaks; `jobdesk health` shows per-source success rates.

## License

MIT — see [LICENSE](LICENSE).