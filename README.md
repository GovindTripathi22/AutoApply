# AutoApply

AutoApply is a local-first job discovery, ATS resume tailoring, application automation, founder outreach, and recruiter inbox tracking workspace.

## Requirements

- **Node.js 22+** (Node 24 recommended; see `.nvmrc`)
- **npm 10+**
- **Playwright Chromium** (required for ATS PDF rendering, automated form filling, and browser-based job search):
  ```bash
  npx playwright install chromium
  ```

## Quick Start (Local Machine)

```bash
npm install
npx playwright install chromium
npm run doctor
npm run dev
```

Open **http://127.0.0.1:3000** in your browser and create your single owner account on first launch.

### Production Build & Run

```bash
npm run build
npm run start
# or in one step:
npm run start:prod
```

## Configuration (`.env`)

Copy `.env.example` to `.env` if you want to configure environment variables. Most API keys can also be saved securely inside **Settings** (encrypted locally in SQLite with AES-256-GCM).

| Variable | Default (Local) | Default (Hosted / Cloud Run) | Purpose |
| --- | --- | --- | --- |
| `PORT` | `3000` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | `0.0.0.0` | Network interface bind address |
| `TRUST_PROXY` | `0` | `1` | Trusted reverse-proxy hop count for `req.ip` rate limiting |
| `DATA_DIR` | `./data` | `./data` | Location for SQLite DB, vault key, generated PDFs, and logs |
| `APP_URL` | *(unset)* | *(unset)* | Public HTTPS origin when hosted behind a reverse proxy |
| `OWNER_SETUP_CODE` | *(unset)* | *(unset)* | Optional one-time code required to create the first owner account |
| `GEMINI_API_KEY` | *(unset)* | *(unset)* | Optional Gemini API key (`gemini-4-hydrogen` / `gemini-embedding-2`) |
| `GROQ_API_KEY` | *(unset)* | *(unset)* | Optional Groq API key fallback |
| `ADZUNA_APP_ID` / `ADZUNA_APP_KEY` | *(unset)* | *(unset)* | Optional Adzuna job board credentials |
| `JOOBLE_API_KEY` | *(unset)* | *(unset)* | Optional Jooble job board API key |
| `VITE_GOOGLE_CLIENT_ID` | *(unset)* | *(unset)* | Optional Google OAuth Web Client ID for Gmail inbox sync |

> **Do not set `NODE_ENV=production` in `.env` during local development.** `npm run dev` passes `--dev` explicitly, and `npm run start` passes `--production`.

## What Works Out of the Box vs. Optional Credentials

- **Works offline / zero credentials**: Profile Vault, Resume import (PDF/DOCX/TXT), Project Vault, deterministic ATS scoring & resume tailoring, local PDF generation (with Chromium), Manual Job Add, Dry-Run Apply, Backup/Export.
- **Works with internet, zero API keys**: Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee, RemoteOK, Remotive, We Work Remotely, Hacker News Who's Hiring, Arbeitnow, Career Page Watcher.
- **Requires optional credentials or login**:
  - **AI tailoring/embeddings**: Gemini API key, Groq API key, or local Ollama (`http://localhost:11434`).
  - **Aggregator boards**: Adzuna (`ADZUNA_APP_ID` + `ADZUNA_APP_KEY`) and Jooble (`JOOBLE_API_KEY`).
  - **Email outreach & inbox tracking**: SMTP credentials, IMAP credentials, or Google OAuth (`VITE_GOOGLE_CLIENT_ID`).
  - **Browser job boards**: LinkedIn, Naukri, Foundit, Instahyre, Wellfound (sign in once via persistent browser profile).

## Hosted / Docker Deployment

When deploying on a server or container behind a reverse proxy:

```bash
HOST=0.0.0.0 PORT=3000 TRUST_PROXY=1 APP_URL=https://autoapply.example.com OWNER_SETUP_CODE=change-this-once npm run start:prod
```

- Always terminate TLS (HTTPS) at your reverse proxy so session cookies are marked `Secure`.
- Set `OWNER_SETUP_CODE` before first boot on any non-loopback interface so nobody else can claim the owner account.

## Desktop (Electron) Shell — Experimental

The `apps/desktop` Electron wrapper is experimental and not required to run AutoApply. The primary supported runtime is the local web server (`npm run dev` / `npm run start:prod`).

## Troubleshooting

- **`Chromium not found. Run: npx playwright install chromium`**: Install Playwright's headless browser (`npx playwright install chromium`), or install Google Chrome / Microsoft Edge on the host.
- **`Production build missing: .../dist/index.html`**: Run `npm run build` before `npm run start`, or use `npm run dev` for development.
- **`better-sqlite3` native module error after upgrading Node**: Run `npm rebuild better-sqlite3` with Node 22+.
- **Diagnose your setup anytime**: Run `npm run doctor`.
