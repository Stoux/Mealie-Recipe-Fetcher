# Mealie TikTok/Instagram Recipe Fetcher /w Gemini

Simple *micro* service that consumes a TikTok/Instagram(/Any YT-DLP supported link with description) and attempts to create a recipe for it in Mealie.

- Consumes URL by exposing HTTP server on :8080/
- Checks if there isn't a recipe already with that original URL
- Uses YT-DLP to extract thumbnail, description & the audio track (as a small mp3, for recipes that are only spoken) from the URL
- Keeps YT-DLP itself up to date: on boot, every 24h, and on-demand when an extraction fails
- Prompts a Gemini model with structured output, retrying with a backoff while Gemini is overloaded (429/5xx) and optionally falling back to other models
- Creates the recipe in Mealie with parsed ingredients (quantity, unit & food, created in Mealie when missing), steps, servings, times, an estimate of the nutrition and up to 5 tags
- Keeps what the model made up apart in notes: what it added or estimated, make-ahead and airfryer tips, substitutions, plus the original caption and a transcript to check against

The prompt is written for a Dutch kitchen (Dutch output, metric units, Dutch supermarkets); see `src/lib/prompt.js` to make it your own.

## Requests

POST JSON to `/`:

| Field | |
|---|---|
| `url` | The video to import (required) |
| `user` | Which Mealie token to use, see `MEALIE_TOKEN_USER_<n>` (default 1) |
| `async` | `true` to answer `202` straight away and POST the outcome to `CALLBACK_URL` once done. Imports then run one at a time. |
| `context` | Anything, handed back untouched in the callback (e.g. a notification tag) |
| `dryRun` | `true` to write nothing and return what would be created |
| `updateSlug` | Re-run an existing recipe: replaces its ingredients, steps, notes & nutrition, adds tags, keeps its name, image and any notes or tags added by hand. Without `url` it fetches the recipe's original URL again. |

The callback gets `{ ok, status: "imported"|"updated"|"exists"|"failed", url, user, context, recipeUrl, name, summary, error }`.

## Installation

1: Clone this repository.

2.A: Docker: Add a `docker-compose.yml`, see `docker-compose.example.yml` as example.

2.B: Manual (requires Node 22 & NPM): `npm ci && node --env-file .env src/index.js`

See `.env.example` for configuration options.

## Keeping YT-DLP current

The binary baked into the image goes stale fast, so the service runs `yt-dlp --update-to $YTDLP_CHANNEL` on boot, every `YTDLP_UPDATE_INTERVAL_HOURS` (24 by default) and once more when an extraction fails (throttled to 1x per hour). A failing update is only logged, it never stops the service.

Updates live in the container layer, so recreating the container starts over from whatever the image contains (and then updates again on boot). Bind mount `/app/lib/yt-dlp` (see `docker-compose.example.yml`) if you'd rather keep the updated binary around, it's replaced in place, just make sure the host file is writable by UID 1000.

