# Job Desk

**A local workspace for finding jobs, preparing resumes, and tracking applications.**

[中文版](README.md) · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)

![Today view with application progress, tasks, and interview plans](docs/screenshots/today.png)

## Quick start

Use Node.js 22 or later. The source release has no npm runtime dependencies.

```bash
git clone https://github.com/Rrrayy/job-desk.git
cd job-desk/v2
npm start
```

Open [http://127.0.0.1:5178](http://127.0.0.1:5178). On Windows, download the portable ZIP from [GitHub Releases](https://github.com/Rrrayy/job-desk/releases/latest), extract it, and run `求职工作台.cmd`.

On Ubuntu 24.04 x86_64, use the official Node.js 22+ distribution to run `cd v2 && npm run build:ubuntu`. Install the resulting `.deb` from `v2/release/ubuntu` with `sudo apt install ./path-to-package.deb`. Launch Job Desk from the applications menu or run `jobdesk`. PDF export can use an installed copy of Google Chrome. Upgrades and removal preserve user data in `${XDG_DATA_HOME:-$HOME/.local/share}/jobdesk`.

## Workflow

- **Find roles.** Scan 11 sources, including Chinese university recruiting portals and Greenhouse and Ashby boards. Filter by city, cohort, discipline, or available job description.
- **Prepare a resume.** Start blank, choose a layout, copy an existing resume, or review imported content. Edit fields alongside a live A4 preview. Export PDF, Word, HTML, or Markdown.
- **Review and apply.** Compare the saved resume with the job description using an optional AI provider. Preview the text extracted from a generated PDF, then save a snapshot of the resume used for an application.
- **Prepare and follow up.** Track interview rounds, notes, real interview questions, and spoken recall in the question bank. View tasks, dates, and outcomes on the board, calendar, and Today view.

<table>
<tr><th>Job pool</th><th>Application board</th></tr>
<tr><td><img src="docs/screenshots/jobs.png" alt="Job pool and filters"></td><td><img src="docs/screenshots/board.png" alt="Application board and stages"></td></tr>
</table>

[Application snapshot demo](docs/screenshots/application.png) · [Today view](docs/screenshots/today.png)

![Interview workspace with upcoming interviews and review entry points](docs/screenshots/interviews.png)

![Application funnel overview](docs/screenshots/funnel.png)

## Version 3.4.4

Today, the job pool, calendar, resumes, the daily digest, and settings now share one Vue router and sidebar shell, with their page content still rendered by the legacy front end inside the shell; the funnel, board, interviews, and question bank are Vue views. The per-job resume flow writes the job key into the address bar, so entering, refreshing, or returning keeps the five-step resume studio in that job's context. The resume studio moves through pick the job, choose a base resume, review fit gaps, edit the role-specific version, and confirm and bind, and marks steps from saved state only. Interview notes support pasting several numbered or bulleted questions at once; the question bank uses dense rows with a centered detail dialog showing answers, review status, and review history, and a completed review round schedules the next date from your self-rating. AI job-preparation suggestions may only cite server-provided sources and are written to Today tasks only after you tick the plans; question-bank import suggestions for categories and duplicates are optional, and unsourced or unparsable replies are rejected while manual flows stay available without a model. The board separates active work, items needing action, and results and history, with history states tucked into the history view. At release, v3.4.4 passed 702 automated tests and a 12/12 MCP audit, and real-browser checks covered the five-step resume flow, a full review round, and successful AI-assisted paths. Downloads are on [GitHub Releases](https://github.com/Rrrayy/job-desk/releases/latest).

## Version 3.4.3

Application stages are now reversible. If you advance a stage by mistake, you can undo it back to the stage your event history shows it was actually in; you can also correct it to an earlier recruiting stage, with interview rounds recalculated. Archived applications can be restored to their pre-archive stage without counting interview rounds twice. The classic web pages and the Vue application board both support undo, correction, restoration, and application details, and show the same state. Guards keep a stale page from overwriting newer progress, and stage timestamps and event records are validated; application dates, notes, and resume snapshots remain unchanged. At release, this version passed 595 automated tests and a 12/12 MCP audit.

## Version 3.4.2

Application details can record interview and written-test deadlines, which also appear on the calendar and the Today view. Calendar tasks can be linked to a specific application, with invalid dates and dangling references rejected. Every page now has a clear URL, so existing bookmarks keep working.

## Version 3.4.0

Job details keep role-specific resume drafts and application snapshots together. The home page offers resume import and templates, and the editor can save reusable profile details. The job pool shows the latest scan result for each source and lets you add missing descriptions. The resume library supports search, archiving, and recovery from the trash.

## Version 3.2

The job detail view now loads the original description when available. PDF printing runs asynchronously, and the workspace can inspect the resulting text layer. Imports have a review step, mobile editors can switch directly to the A4 preview, and application records can preserve the resume version sent at the time.

## Privacy and verification

The server listens on loopback (127.0.0.1) by default and keeps records in the local data directory. There are no accounts and no cloud service. AI diagnostics are optional: you supply your own provider address and API key in Settings, and the relevant resume, job description, or profile is sent only to the provider you configure. The tool does not score resumes, does not apply on your behalf, and your key is stored locally and never echoed back in full. PDF generation uses an installed copy of Edge or Chrome, and scanned documents need a text layer. Job coverage, description completeness, and source availability change as upstream sites change. The current UI is primarily Simplified Chinese.

Run `npm run verify` from `v2`: it performs a secret scan, type check, the current automated test suite, and the 12/12 MCP audit. The v3.4.4 release passed 702 automated tests; the 595-test count above describes the v3.4.3 release.

[CLI and development guide](v2/README.md) · [Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)
