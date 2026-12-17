# Ambient Intern (prototype)

A live research feed for a second screen. Open it on an iPhone, iPad or Mac, tap **Start listening**, and talk normally. Every person, company, product, place or unfamiliar term that comes up is researched within a few seconds and shown as an item in a scrolling feed, with **More**, **Useful** and **Irrelevant** buttons.

This is Phase 1 (Listen mode) of the build plan. The Chrome extension comes in Phase 2.

## Privacy

- Nothing is recorded. Audio streams to the transcription service and is not saved by this app.
- The transcript exists only in the open browser tab, and lines older than 10 minutes are wiped. Closing the tab wipes everything.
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

## Personalization

Context Chief asks nothing up front. After a listening session that produced a few cards, it asks one short question at the top of the feed (at most every 4 hours), highest-leverage first: line of work, what you mostly use it for, how much you want on screen, topics you know cold, and where you're based (offered from the connection's rough location, not GPS). Every question has Skip and "Don't ask me these". All answers are editable under Settings, Your profile.

It also learns from use: for each kind of card (people, companies, terms...) it counts how many were shown and how many were opened (Go deeper, a source tap, or thumbs up). Once there's enough data, it tells the spotter which kinds you tend to open and which you ignore. Only those per-kind counts are kept, never the names.

Answers plus the learned summary are sent with every lookup as "ABOUT THE USER" (code: `public/profile-core.js`).

## Accounts and usage tracking (optional)

Without accounts, the profile lives on the device and nothing changes. With Supabase set up, people can sign in with an emailed 6-digit code (or the link in the same email); their profile then syncs across iPad, iPhone and Mac. Usage (sessions, listening minutes, lookups, estimated cost) is counted per device per day, and tied to the person when they sign in on that device. Admins (`ADMIN_EMAILS`) see it at `/admin.html`. Stored: email, profile answers, per-kind counts and daily usage numbers. Never transcripts or names heard.

One-time setup (about 15 minutes):

1. At [supabase.com](https://supabase.com), create a free project (any name and database password; a US region).
2. In the project, open **SQL Editor**, paste all of `supabase/schema.sql`, and click **Run**. (Run it again after updates; it's safe to re-run.)
3. **Authentication > URL Configuration**: set Site URL to `https://www.contextchief.com` and add `https://www.contextchief.com/**` and `https://ambient-intern-et7e.vercel.app/**` as redirect URLs.
4. **Authentication > Emails > Templates**: in both **Magic link** and **Confirm signup**, add a line such as `Your Context Chief code: {{ .Token }}` and save.
5. **Project Settings > API Keys**: copy the Project URL, the **publishable** key and the **secret** key.
6. In Vercel environment variables add `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and `ADMIN_EMAILS` (your email; comma separate several). Redeploy.

**Access code once.** Someone who enters the access code while signed in becomes a member. After that, signing in is enough on any device; they never type the code again.

**Daily listening alert (optional).** When a signed-in person passes `ALERT_HOURS` (default 3) of listening in a day (UTC), one email goes to `ALERT_EMAIL`, at most once per person per day. To switch it on: sign up at [resend.com](https://resend.com) with the email that should receive alerts, create an API key, and add `RESEND_API_KEY` and `ALERT_EMAIL` in Vercel, then redeploy. Without your own domain verified in Resend, it can only send to the address you signed up with, which is all this needs.

Supabase's built-in email sender only allows a few emails an hour, which is fine for testing. Before inviting many people, connect a mail service under Authentication > Emails > SMTP settings.

## Settings in the app

- **Access code**: the passphrase set as `ACCESS_CODE`, so nobody else can use your keys.
- **About me**: a few lines about you; it shapes what gets emphasized.
- **Names to listen for**: helps transcription spell names you expect (for example Onyx, Kalshi).

## Running it

On the hosted version (needed for iPhone and iPad, because the microphone only works over HTTPS), set `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY`, `BRAVE_API_KEY` and `ACCESS_CODE`, plus `SERPER_API_KEY` (optional, about 5x cheaper search with Google results; Brave becomes the fallback) as environment variables.

On a Mac, for local testing: install Node.js 20 or later, copy `.env.example` to `.env`, fill in the keys, then run `npm install` and `npm run dev`, and open http://localhost:3000.

Tests: `npm test` runs the API routes against fake Anthropic and search servers. No real keys needed.
