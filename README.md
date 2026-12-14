# Ambient Intern (prototype)

A live research feed for a second screen. Open it on an iPhone, iPad or Mac, tap **Start listening**, and talk normally. Every person, company, product, place or unfamiliar term that comes up is researched within a few seconds and shown as an item in a scrolling feed, with **More**, **Useful** and **Irrelevant** buttons.

This is Phase 1 (Listen mode) of the build plan. The Chrome extension comes in Phase 2.

## Privacy

- Nothing is recorded. Audio streams to the transcription service and is not saved by this app.
- The transcript exists only in the open browser tab, and lines older than 10 minutes are wiped. Closing the tab wipes everything.
- **Save notes** (end of session): pick which notes to keep, then Share or email, Copy, or PDF. This all happens on the device; only the ticked notes are included, never the transcript. "Clear feed" wipes the session immediately.
- Ratings keep only metadata (name, type, useful or not), stored in the browser.
- People lookups stick to public professional facts. Home addresses, phone numbers and family details are excluded.
- It only listens while the page is open and on screen, and the device shows its microphone indicator.

## How it works

1. **Hear**: the browser sends microphone audio straight to Deepgram (Nova-3 streaming) using a token that expires after 60 seconds, so the real key never reaches the device.
2. **Spot**: each finished phrase goes to `/api/spot`, where Claude Haiku 5.5 (low effort) lists the names and terms worth researching, using the last 90 seconds as context to pick the right person.
3. **Research**: each item goes to `/api/research`: one web search (Brave), then a short summary from Claude Haiku 5.5, streamed as it is written.
4. **More**: `/api/more` runs three searches and has Claude Sonnet 5.5 write a deeper profile. It uses Anthropic's server-side fallback, so if the model declines a request, the API retries on a fallback model.

Each item shows how many seconds it took from the phrase ending to the item appearing ("on screen") and to the first facts ("facts"). The header shows the running cost of the session.

## Accounts you need

| Service | What for | Cost |
| --- | --- | --- |
| Anthropic API (console.anthropic.com) | Spotting and summaries | About $0.10 to $1 per hour of conversation; set a monthly spend limit |
| Deepgram (deepgram.com) | Live transcription | About $0.29 per hour |
| Brave Search API (brave.com/search/api) | Web search | $5 per 1,000 searches |

## Settings in the app

- **Access code**: the passphrase set as `ACCESS_CODE`, so nobody else can use your keys.
- **About me**: a few lines about you; it shapes what gets emphasized.
- **Names to listen for**: helps transcription spell names you expect (for example Onyx, Kalshi).

## Running it

On the hosted version (needed for iPhone and iPad, because the microphone only works over HTTPS), set `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY`, `BRAVE_API_KEY` and `ACCESS_CODE`, plus `SERPER_API_KEY` (optional, about 5x cheaper search with Google results; Brave becomes the fallback) as environment variables.

On a Mac, for local testing: install Node.js 20 or later, copy `.env.example` to `.env`, fill in the keys, then run `npm install` and `npm run dev`, and open http://localhost:3000.

Tests: `npm test` runs the API routes against fake Anthropic and search servers. No real keys needed.
