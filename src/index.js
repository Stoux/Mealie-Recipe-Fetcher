import http from 'node:http';
import {GoogleGenAI} from '@google/genai';
import {getAudio, getVideoDetails, updateYtDlp, validateYtDlp} from "./lib/yt-dlp.js";
import {doErrorResponse, gatherPostedJson, parseRequestBody} from "./lib/request.js";
import {Mealie} from "./lib/mealie.js";
import {generateWithRetry, parseRecipeJson} from "./lib/gemini.js";
import {buildPrompt, RECIPE_SCHEMA, SYSTEM_INSTRUCTION} from "./lib/prompt.js";
import {NOTE_TITLES, Organizers, summarize, toMealie} from "./lib/recipe.js";

// Configuration
const YTDLP_PATH = process.env.YTDLP_PATH || '/app/lib/yt-dlp';
const YTDLP_CHANNEL = process.env.YTDLP_CHANNEL || 'stable';
const YTDLP_UPDATE_INTERVAL_HOURS = parseFloat(process.env.YTDLP_UPDATE_INTERVAL_HOURS || '24');
const YTDLP_UPDATE_RETRY_THROTTLE_MS = 60 * 60 * 1000;
const LISTEN_PORT = process.env.LISTEN_PORT || 8080;
const PROTECT_WITH_TOKEN = process.env.PROTECT_WITH_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
const GEMINI_FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODELS || '').split(',').map(model => model.trim()).filter(Boolean);
const GEMINI_THINKING_LEVEL = process.env.GEMINI_THINKING_LEVEL || 'LOW';
const AUDIO_MAX_SECONDS = parseFloat(process.env.AUDIO_MAX_SECONDS || '1200');
const MEALIE_HOST = process.env.MEALIE_HOST;
const MEALIE_PUBLIC_HOST = process.env.MEALIE_PUBLIC_HOST || MEALIE_HOST;
const MEALIE_TOKEN = process.env.MEALIE_TOKEN;
const CALLBACK_URL = process.env.CALLBACK_URL;

// A caller that waits can't wait long; a queued import can sit out a longer Gemini hiccup
const delays = (value) => value.split(',').map(seconds => parseFloat(seconds) * 1000).filter(ms => ms > 0);
const GEMINI_RETRY_DELAYS_MS = delays(process.env.GEMINI_RETRY_DELAYS || '3,10,20');
const GEMINI_ASYNC_RETRY_DELAYS_MS = delays(process.env.GEMINI_ASYNC_RETRY_DELAYS || '5,15,45,90,180');

if (!YTDLP_PATH || !LISTEN_PORT || !GEMINI_API_KEY || !GEMINI_MODEL ||!MEALIE_HOST ||!MEALIE_TOKEN) {
    console.error(`Missing configuration env`);
    process.exit(1); // Exit if the file doesn't exist
}

// Setup clients
const ai = new GoogleGenAI({apiKey: GEMINI_API_KEY});
const mealieClients = {
    1: new Mealie(MEALIE_HOST, MEALIE_TOKEN),
};

// Load for any additional users
Object.keys(process.env).forEach(key => {
   const tokenMatch = /MEALIE_TOKEN_USER_(\d+)$/.exec(key);
   if (tokenMatch && process.env[key]) {
       mealieClients[parseInt(tokenMatch[1], 10)] = new Mealie(MEALIE_HOST, process.env[key]);
   }
});


// Make sure YT-DLP exists & works
await validateYtDlp(YTDLP_PATH);

// Extractors break all the time, so update on boot & keep updating while we run
if (YTDLP_UPDATE_INTERVAL_HOURS > 0) {
    await updateYtDlp(YTDLP_PATH, YTDLP_CHANNEL);
    setInterval(() => updateYtDlp(YTDLP_PATH, YTDLP_CHANNEL), YTDLP_UPDATE_INTERVAL_HOURS * 60 * 60 * 1000);
}

// Async imports run one at a time: no point in hitting an overloaded Gemini in parallel
let queue = Promise.resolve();
let queued = 0;

// Start the processing server
const server = http.createServer(handleRequest);

server.listen(LISTEN_PORT, () => {
    console.log();
    console.log('=== SERVER STARTED ===')
    console.log(`Server listening on http://localhost:${LISTEN_PORT}`);
});

server.on('error', (err) => {
    if (err.code === 'EACCES') {
        console.error(`Error: Permission denied to bind to port ${LISTEN_PORT}. Try running with sudo or choosing a port > 1024.`);
    } else if (err.code === 'EADDRINUSE') {
        console.error(`Error: Port ${LISTEN_PORT} is already in use.`);
    } else {
        console.error('Server error:', err);
    }
    process.exit(1);
});



// Handle a new incoming request
async function handleRequest(req, res) {
    console.log();

    // Only accept POST requests to the root path for this example
    if (req.method !== 'POST' || req.url !== '/') {
        doErrorResponse(res, 404, { error: 'Not Found' });
        return;
    }

    if (PROTECT_WITH_TOKEN && req.headers.authorization !== `Bearer ${PROTECT_WITH_TOKEN}`) {
        doErrorResponse(res, 401, { error: 'Invalid token' });
        return;
    }

    // Gather the posted data
    const body = await gatherPostedJson(req);
    const requestData = parseRequestBody(res, body);
    if (!requestData) {
        return;
    }

    // Check if Mealie is configured for this user
    const mealie = mealieClients[requestData.user];
    if (!mealie) {
        doErrorResponse(res, 404, { error: 'User not found' });
        return;
    }

    // Answer right away and report back on the callback once done
    if (requestData.async === true) {
        if (!CALLBACK_URL) {
            doErrorResponse(res, 400, { error: 'Async needs CALLBACK_URL to be configured' });
            return;
        }

        queued++;
        console.log(`=> Queued (${queued} waiting): ${requestData.url ?? requestData.updateSlug}`);
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Queued', position: queued }));

        queue = queue.then(async () => {
            const outcome = await processRequest(requestData, mealie, GEMINI_ASYNC_RETRY_DELAYS_MS);
            queued--;
            await callback(requestData, outcome);
        });
        return;
    }

    const outcome = await processRequest(requestData, mealie, GEMINI_RETRY_DELAYS_MS);
    if (outcome.status >= 400) {
        doErrorResponse(res, outcome.status, outcome.body);
        return;
    }
    res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(outcome.body));
}

/**
 * Tells the caller (a Home Assistant webhook) how a queued import went. The request's `context`
 * comes back untouched, so the caller can tie it to its own push.
 */
async function callback(requestData, outcome) {
    const payload = {
        ok: outcome.status < 400,
        status: outcome.status === 409 ? 'exists' : (outcome.status < 400 ? (requestData.updateSlug ? 'updated' : 'imported') : 'failed'),
        url: requestData.url,
        user: requestData.user,
        context: requestData.context ?? null,
        ...(outcome.status < 400 || outcome.status === 409 ? outcome.body : { error: errorText(outcome.body) }),
    };

    for (const attempt of [1, 2, 3]) {
        try {
            const response = await fetch(CALLBACK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(15 * 1000),
            });
            if (response.ok) {
                console.log(`=> Callback sent (${payload.status})`);
                return;
            }
            console.log(`=> Callback answered ${response.status}`);
        } catch (error) {
            console.log(`=> Callback failed: ${error.message}`);
        }
        await new Promise(resolve => setTimeout(resolve, attempt * 10 * 1000));
    }
}

function errorText(body) {
    if (typeof body === 'string') {
        return body;
    }
    if (body?.error) {
        return typeof body.error === 'string' ? body.error : JSON.stringify(body.error);
    }

    return JSON.stringify(body).slice(0, 300);
}

/**
 * The actual import: details and audio via yt-dlp, Gemini, then the recipe in Mealie.
 *
 * @returns {Promise<{status: number, body: object|string}>}
 */
async function processRequest(requestData, mealie, retryDelaysMs) {
    const dryRun = requestData.dryRun === true;
    const updateSlug = typeof requestData.updateSlug === 'string' && requestData.updateSlug ? requestData.updateSlug : null;
    console.log(`=> Request received for user ${requestData.user}${dryRun ? ' (dry run)' : ''}${updateSlug ? ` (update ${updateSlug})` : ''}:`, requestData.url);

    let aiResponse = undefined;

    try {
        // A re-run without a URL takes the one the recipe was imported from
        if (updateSlug && !requestData.url) {
            requestData.url = (await mealie.getRecipe(updateSlug)).orgURL;
            if (!requestData.url) {
                return { status: 422, body: { error: `Recipe ${updateSlug} has no original URL to fetch again` } };
            }
            console.log(`=> Original URL of ${updateSlug}: ${requestData.url}`);
        }

        // Check if Mealie already has that recipe; a re-run of an existing one obviously does
        if (!dryRun && !updateSlug) {
            console.log('=> Checking Mealie for duplicate recipe')
            const existingSlug = await mealie.findRecipeByUrl(requestData.url);
            if (existingSlug) {
                console.log(`=> Already exists: ${existingSlug}`);
                return { status: 409, body: { message: 'Already exists in Mealie', recipeUrl: recipeUrl(existingSlug) } };
            }
        }

        // Fetch the details via YTDLP
        console.log('=> Fetching YT-DLP video details')
        let videoInfo;
        try {
            videoInfo = await getVideoDetails(YTDLP_PATH, requestData.url);
        } catch (ytdlpError) {
            // Probably a broken extractor, see if a newer yt-dlp fixes it before giving up
            console.log('=> YT-DLP failed, checking for an update')
            if (!await updateYtDlp(YTDLP_PATH, YTDLP_CHANNEL, YTDLP_UPDATE_RETRY_THROTTLE_MS)) {
                throw ytdlpError;
            }

            console.log('=> Retrying with the updated yt-dlp')
            videoInfo = await getVideoDetails(YTDLP_PATH, requestData.url);
        }
        console.log('=> Success! Video title:', videoInfo.title);

        // Spoken recipes are common, so the audio goes along (speech only, no video)
        let audio = null;
        if (!videoInfo.duration || videoInfo.duration <= AUDIO_MAX_SECONDS) {
            console.log('=> Fetching audio');
            audio = await getAudio(YTDLP_PATH, requestData.url);
        }

        const organizers = new Organizers(mealie, dryRun);
        await organizers.load();

        // Prompt gemini to fetch that data
        console.log(`=> Prompting Gemini ${GEMINI_MODEL} (${audio ? 'caption + audio' : 'caption only'})`)
        const parts = [{text: buildPrompt(videoInfo, organizers.tagNames, Boolean(audio))}];
        if (audio) {
            parts.push({inlineData: audio});
        }
        aiResponse = await generateWithRetry(ai, [GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS], {
            contents: [{role: 'user', parts}],
            config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: 'application/json',
                responseJsonSchema: RECIPE_SCHEMA,
                thinkingConfig: {thinkingLevel: GEMINI_THINKING_LEVEL},
            },
        }, retryDelaysMs)
        const usage = aiResponse.usageMetadata ?? {};
        console.log(`=> Gemini ${aiResponse.modelVersion ?? GEMINI_MODEL}: ${usage.promptTokenCount ?? '?'} in, ${usage.candidatesTokenCount ?? '?'} out, ${usage.thoughtsTokenCount ?? 0} thinking`);
        const result = parseRecipeJson(aiResponse.text);
        const fields = await toMealie(result, organizers, videoInfo);
        const summary = summarize(result);

        if (dryRun) {
            console.log('=> Dry run, nothing written');
            return { status: 200, body: { dryRun: true, name: result.name, summary, created: organizers.created, usage, gemini: result, fields } };
        }

        // A re-run that finds no recipe must not wipe one that is there (made by hand, or by an
        // older prompt that filled in a recipe from the dish name)
        if (updateSlug && !result.hasRecipe) {
            console.log(`=> No recipe in the post, leaving ${updateSlug} as it is`);
            return { status: 422, body: { error: 'Geen recept gevonden in de post, bestaand recept niet aangepast', recipeUrl: recipeUrl(updateSlug) } };
        }

        let slug;
        let name = result.name;
        if (updateSlug) {
            // Keep the name (a new name means a new slug, and links break), the image, and
            // the tags and notes someone added by hand
            console.log(`=> Updating existing recipe ${updateSlug}`);
            const existing = await mealie.getRecipe(updateSlug);
            const ours = Object.values(NOTE_TITLES);
            await mealie.updateRecipe(updateSlug, {
                ...fields,
                tags: [...existing.tags, ...fields.tags.filter(tag => !existing.tags.some(old => old.id === tag.id))],
                notes: [...fields.notes, ...(existing.notes ?? []).filter(note => !ours.includes(note.title))],
                settings: {...existing.settings, showNutrition: Boolean(fields.nutrition)},
            });
            slug = updateSlug;
            name = existing.name;
        } else {
            console.log('=> Creating new recipe');
            slug = await mealie.createRecipe(result.name);
            await mealie.updateRecipe(slug, {
                ...fields,
                orgURL: requestData.url,
                settings: {public: false, showNutrition: Boolean(fields.nutrition), showAssets: false, landscapeView: false, disableComments: false, locked: false},
            });
            if (videoInfo.thumbnail) {
                await mealie.scrapeImage(slug, videoInfo.thumbnail).catch(error => console.log(`=> Image failed: ${error.message}`));
            }
        }

        console.log(`=> Recipe ${updateSlug ? 'updated' : 'imported'}: ${recipeUrl(slug)}`);
        return {
            status: 200,
            body: {
                message: updateSlug ? 'Recipe updated' : 'Recipe imported',
                url: recipeUrl(slug),
                recipeUrl: recipeUrl(slug),
                name,
                summary,
            },
        };
    } catch (error) {
        if (aiResponse && aiResponse.text) {
            console.log('-- AI Response --')
            console.log(aiResponse.text);
            console.log('-- END AI RESPONE --');
        }
        if (error.response) {
            error = { status: error.status, data: error.response.data }
        } else if (error instanceof Error) {
            error = { error: error.message };
        }
        console.error('=> Import failed:', error);

        return { status: 500, body: error };
    }
}

function recipeUrl(slug) {
    return `${MEALIE_PUBLIC_HOST}/g/home/r/${slug}`;
}
