# FinTrack — Smart OCR Ledger for Micro Businesses

An AI-powered bookkeeping app that recognizes handwritten ledgers, receipts, chat invoices, and bank transfers through adaptive multi-pass OCR.

## Features

- **Scan** — Upload photos of receipts, handwritten cost tallies, GCash/Maya screenshots, or any financial document
- **Adaptive OCR** — Automatically detects document type and applies specialized prompts for handwritten vs printed text
- **Multi-pass verification** — Two independent scans cross-checked with per-item confidence scoring
- **Manual entry** — Add ledger entries by hand with full line-item support
- **Ledger** — Expandable entries with inline editing, category filtering, and CSV export
- **Analytics** — Spending trends, category breakdown donut chart, income vs expenses, and top expenses ranking

## Deploy to Netlify

### Option 1: Drag & Drop
1. Run `npm run build` locally
2. Drag the `dist` folder to [Netlify Drop](https://app.netlify.com/drop)
3. Note: OCR won't work without the serverless function — use Option 2 instead

### Option 2: Git Deploy (Recommended)
1. Push this folder to a GitHub/GitLab repo
2. Go to [Netlify](https://app.netlify.com) → "Add new site" → "Import an existing project"
3. Select your repo
4. Build settings are auto-detected from `netlify.toml`:
   - **Build command:** `npm run build`
   - **Publish directory:** `dist`
5. Add your API key in **Site Settings → Environment Variables:**
   - Key: `ANTHROPIC_API_KEY`
   - Value: your Anthropic API key (get one at https://console.anthropic.com)
6. Deploy!

### Option 3: Netlify CLI
```bash
npm install -g netlify-cli
netlify login
netlify init
netlify env:set ANTHROPIC_API_KEY sk-ant-your-key-here
netlify deploy --prod
```

## Local Development

```bash
npm install
npm run dev
```

Note: For local OCR to work, you'll need the Netlify CLI running the serverless function:

```bash
netlify dev
```

This runs the Vite dev server AND the serverless function at `http://localhost:8888`.

## Project Structure

```
fintrack/
├── index.html              # Entry HTML
├── netlify.toml            # Netlify build config + SPA redirects
├── netlify/
│   └── functions/
│       └── ocr.mjs         # Serverless proxy for Anthropic API
├── src/
│   ├── main.jsx            # React entry point
│   ├── index.css           # Global styles
│   └── App.jsx             # Full application (~1900 lines)
├── package.json
├── vite.config.js
├── .env.example
└── .gitignore
```

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `ANTHROPIC_API_KEY` | Yes | Your Anthropic API key for Claude Vision OCR |

## Tech Stack

- **React 18** + **Vite** — fast builds and HMR
- **Recharts** — analytics charts
- **Claude Sonnet** — adaptive multi-pass OCR via Anthropic API
- **Netlify Functions** — serverless API proxy (keeps your API key secure)
- **localStorage** — persistent ledger storage on device
"# Test__" 
