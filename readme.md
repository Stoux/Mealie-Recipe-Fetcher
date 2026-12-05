# Mealie TikTok/Instagram Recipe Fetcher /w Gemini

Simple *micro* service that consumes a TikTok/Instagram(/Any YT-DLP supported link with description) and attempts to create a recipe for it in Mealie.

- Consumes URL by exposing HTTP server on :8080/
- Checks if there isn't a recipe already with that original URL
- Uses YT-DLP to extract thumbnail & description from the URL
- Keeps YT-DLP itself up to date: on boot, every 24h, and on-demand when an extraction fails
- Prompts a Gemini model to create a (best effort) Recipe@Schema.org JSON, retrying with a backoff while Gemini is overloaded (429/5xx) and optionally falling back to other models
- Post that JSON to Mealie to create a new recipe for (+ attach original URL to it)

## Installation

1: Clone this repository.

2.A: Docker: Add a `docker-compose.yml`, see `docker-compose.example.yml` as example.

2.B: Manual (requires Node 22 & NPM): `npm ci && node --env-file .env src/index.js`

See `.env.example` for configuration options.

## Keeping YT-DLP current

The binary baked into the image goes stale fast, so the service runs `yt-dlp --update-to $YTDLP_CHANNEL` on boot, every `YTDLP_UPDATE_INTERVAL_HOURS` (24 by default) and once more when an extraction fails (throttled to 1x per hour). A failing update is only logged, it never stops the service.

Updates live in the container layer, so recreating the container starts over from whatever the image contains (and then updates again on boot). Bind mount `/app/lib/yt-dlp` (see `docker-compose.example.yml`) if you'd rather keep the updated binary around, it's replaced in place, just make sure the host file is writable by UID 1000.

## TODOs

- Add notification bus