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

## Optional backup model (off by default)

When Gemini is busy or down (a rate limit, used-up quota or a server error), text chat can be
answered by a backup model instead of showing an error. It is off unless you switch it on, and
nothing changes for users until you do. Gemini is always tried first. The backup is used only for
text chat without attachments: document scans, read-aloud and voice stay on Gemini. The backup has
no web search, so its replies open with a short notice and it is told not to invent citations.

The backup can be any OpenAI-compatible endpoint. This repo documents
[FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi) (MIT licence), a self-hosted router that
puts many providers' free tiers behind one `/v1` address and moves to the next provider when one
hits its limit. A single provider's own API (for example Groq, Mistral or OpenRouter) works the
same way and is simpler to run.

**Read this before you switch it on.**

- FreeLLMAPI's maintainer describes it as single-user and "for personal experimentation and
  learning, not production", and its own terms review says not to share the endpoint with other
  people. Ask DHARMA's visitors would be sharing it. Each provider's own terms still apply to you.
- Free tiers often let the provider keep and learn from prompts. Google's Gemini API terms, for
  example, say not to send sensitive, confidential or personal information to its unpaid tier.
  People ask Ask DHARMA about their own legal problems, so prefer providers that don't train on
  API data, and say so in the site's privacy notice.
- In FreeLLMAPI's chain, turn off providers whose terms rule out this use. Its May 2026 review
  marks Cohere "avoid" and NVIDIA "evaluation only".

**Hosting FreeLLMAPI** (on a small server you control, not on Vercel):

1. On a Linux server with Docker, follow FreeLLMAPI's
   [install guide](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/install/01-install.md).
   Its compose file publishes the port on `127.0.0.1:3001` only; keep it that way.
2. Open the dashboard through an SSH tunnel (`ssh -L 3001:127.0.0.1:3001 your-server`, then
   http://localhost:3001), create the admin account, add provider keys on the **Keys** page,
   and copy the unified `freellmapi-...` key from the page header. If it asks for a setup code,
   the code is in `docker compose logs freellmapi`.
3. Put an HTTPS reverse proxy (Caddy or nginx) in front of it that forwards only `/v1/` to
   `127.0.0.1:3001`, so the dashboard is never reachable from the internet. Vercel must reach
   the router over https; plain http is refused unless the address is localhost.
4. Optional: set `CATALOG_SYNC_DISABLED=1` in FreeLLMAPI's `.env` to stop its twice-daily
   download of the model catalog from its maker's site. That download sends no prompts.

**Switching it on in Ask DHARMA.** In Vercel, **Settings → Environment Variables**, add these for
the environment you want (try **Preview** first), then redeploy:

| Variable | Value |
|---|---|
| `LLM_FALLBACK_ENABLED` | `true` (anything else keeps it off) |
| `LLM_FALLBACK_BASE_URL` | the router's address ending in `/v1`, e.g. `https://router.example.com/v1` |
| `LLM_FALLBACK_API_KEY` | the unified `freellmapi-...` key, or the provider's key |
| `LLM_FALLBACK_MODEL` | optional; `auto` by default, which lets FreeLLMAPI pick |

The function log says "answering with the backup model" each time it is used. To switch it off,
delete `LLM_FALLBACK_ENABLED` or set it to `false` and redeploy.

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
