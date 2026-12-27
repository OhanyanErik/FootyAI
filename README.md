# FootyAI

React football match centre with a Node backend for ESPN fixtures, weekly news and Gemini analysis.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm ci`.
3. Copy `.env.example` to `.env` and add `GEMINI_API_KEY` from Google AI Studio. Keep `.env` private; Git ignores it.
4. Run `npm start` and open the local URL printed in the terminal.

The local command starts the React development server and a private API bridge on `127.0.0.1`. Fixture scores come from ESPN's all-soccer scoreboard feed. News is collected from ESPN league news feeds, filtered to the current Monday–Sunday week, and cached for 15 minutes. Fixture data is cached for two minutes.

## Production build

Run `npm ci` and `npm run build`. Then start the production server with `npm run start:prod`. It serves the built site and `/api` routes from one origin, reads the host's `PORT`, and binds to `0.0.0.0` in production. Set `NODE_ENV=production`, `GEMINI_API_KEY`, and optionally `GEMINI_MODEL` in the host's secret/environment settings. Never put the Gemini key in React code or a public repository.

## Deploy with Render

`render.yaml` defines a single Node web service. To deploy it, push this project to a Git repository, create a Render Blueprint from that repository, and add the Gemini API key when Render prompts for the `GEMINI_API_KEY` secret. The service checks `/api/health` after deploy. Do not commit `.env`.

The Blueprint uses Render's free plan, which sleeps after 15 minutes without requests; the first request after sleeping can take about a minute to wake the service. Choose an always-on plan if that delay is not acceptable for your visitors.

## Checks

- `npm run build` — production frontend build.
- `node --check server/api.js` — backend syntax check.

Gemini receives only the selected teams, league, match status and score when available. The app does not yet connect team form, injuries, lineups or a betting odds service, so Gemini may say that it lacks enough information to make a reliable prediction. The current `Get started` button opens predictions; user accounts are not implemented.

## Grounded match analysis

Google Search grounding is an opt-in server feature. Set `GEMINI_SEARCH_GROUNDING=true` in the private `.env` file or the host environment, then restart the server. Gemini will research the fixture and return source links when available. The default is `false`. Search grounding for Gemini 3.1 Flash-Lite requires a paid Gemini API project. Google lists 5,000 free search requests per month on the paid tier, then 14 US dollars per 1,000 requests. One analysis may trigger multiple search requests, so review billing before enabling it.

Repeated successful analyses for the same fixture, score, and language are cached by the backend for 30 minutes. The cache is held in server memory and clears when the server restarts.

## Local Ollama fallback

`AI_PROVIDER=auto` tries a local Ollama server before Gemini. Install Ollama, download a local model such as `llama3.2:3b` with `ollama pull llama3.2:3b`, start Ollama, and restart FootyAI. Set `AI_PROVIDER=ollama` to use only the local model and skip Gemini API request limits. In auto mode, Gemini remains the fallback if Ollama is unavailable. A hosted Render instance cannot reach Ollama on your personal computer; a no-quota public setup requires Ollama to run on the same machine or network as the backend. Local models can be slower and may give less detailed football analysis than Gemini. Local Ollama does not use Google Search grounding.