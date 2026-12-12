<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/drive/1IaZMmyITpJdTs0QmTKtVIN6XkqXq5RIu

## Run Locally

**Prerequisites:**  Node.js 20 or later


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
   (`API_KEY` also works)
3. Run the app:
   `npm run dev`

`npm run dev` also runs the server function in `api/gemini.ts` locally, so chat, document scan
and voice work without the Vercel CLI. `npm run preview` serves only the built page, without it.

## How the Gemini API key is kept secret

The browser never receives the Gemini API key. It sends its requests to `/api/gemini`, a Vercel
server function (`api/gemini.ts`), which adds the key and calls Gemini. Voice mode gets a
short-lived, single-use token from the same function instead of the key.

To deploy on Vercel:

1. In the Vercel project, open **Settings → Environment Variables**.
2. Add `GEMINI_API_KEY` with your Gemini API key, for the **Production** and **Preview**
   environments. (`API_KEY` also works.)
3. Redeploy. If the key is missing, the app shows its usual error message and the function log
   says "GEMINI_API_KEY is missing".

Anyone who uses the site can still send requests through `/api/gemini`, so set a usage quota or
a budget alert on the key in the Google Cloud console. If the key was ever built into an earlier
version of the site, create a new key and delete the old one: copies of the old JavaScript may
still contain it.

## Advocate suite (Claude skills)

This repository also holds five Claude skills for Indian advocates (Supreme Court of India and
Karnataka High Court practice: research, drafting, strategy, hearings, practice areas and chamber
management). Install them in Claude Code on any computer with:

`/plugin install indian-advocate-suite --marketplace dharmaforindia/Ask-DHARMA-AI`

See [ADVOCATE-SUITE.md](ADVOCATE-SUITE.md) for the Claude app and other install options.

## Claude Code tools for Indian data

Claude Code sessions in this repository can also use three free open-source tools: the
`bharat-courts` skill (court judgments, case status and cause lists; automated CAPTCHA solving is
off), the `india-stack` MCP server (offline GSTIN, PAN, IFSC and other checks) and the
`playwright` MCP server ([microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp),
Apache-2.0), a headless Firefox browser for reading live pages such as court sites, gazettes and
notifications. They are not part of the deployed site. See the "Claude Code tools for Indian data" section of
[CLAUDE.md](CLAUDE.md) for what each does and how to enable it.

To use the same browser in every Claude Code project on your computer, not only this one, run
this once in a terminal (Node 20 or later):

```
npx -y @playwright/mcp@0.0.87 install-browser firefox
claude mcp add --scope user playwright -- npx -y @playwright/mcp@0.0.87 --browser firefox --headless --isolated --no-webmcp
```

## Live information in the app

When web search or case-law mode is on, the app's chat uses Gemini's Google Search grounding and,
on the standard (non deep-reasoning) model, Gemini's URL context tool, so it can read the full
text of a public judgment, notification or page link you paste. Pages it read appear in the
sources list under the answer.
