
// Overloaded / rate limited / flaky: worth another go. A 400 or 403 won't fix itself.
const RETRYABLE_STATUSES = [429, 500, 502, 503, 504];

/**
 * The SDK's ApiError carries the HTTP status, older errors only had it in the message:
 * "got status: 503 Service Unavailable".
 *
 * @returns {number|undefined}
 */
export function errorStatus(error) {
    if (Number.isInteger(error?.status)) {
        return error.status;
    }
    const match = /got status: (\d{3})/.exec(error?.message ?? '');

    return match ? parseInt(match[1], 10) : undefined;
}

export function isRetryable(error) {
    return RETRYABLE_STATUSES.includes(errorStatus(error));
}

/**
 * Generate content, retrying with a backoff while Gemini is overloaded, then one go on each
 * fallback model. Anything that isn't a retryable status is thrown right away.
 *
 * @param {import('@google/genai').GoogleGenAI} ai
 * @param {string[]} models Primary model first, then the fallbacks
 * @param {{contents: any, config?: object}} request Everything but the model
 * @param {number[]} delaysMs Waits between the attempts on the primary model
 * @param {(ms: number) => Promise<void>} sleep
 */
export async function generateWithRetry(ai, models, request, delaysMs, sleep = defaultSleep) {
    let lastError;

    for (const [index, model] of models.entries()) {
        const waits = index === 0 ? delaysMs : [];

        for (let attempt = 0; attempt <= waits.length; attempt++) {
            try {
                return await ai.models.generateContent({...request, model});
            } catch (error) {
                if (!isRetryable(error)) {
                    throw error;
                }
                lastError = error;

                if (attempt < waits.length) {
                    console.log(`=> Gemini ${model} returned ${errorStatus(error)}, retrying in ${waits[attempt] / 1000}s`);
                    await sleep(waits[attempt]);
                } else if (index + 1 < models.length) {
                    console.log(`=> Gemini ${model} returned ${errorStatus(error)}, falling back to ${models[index + 1]}`);
                }
            }
        }
    }

    throw lastError;
}

function defaultSleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Structured output should be bare JSON, but tolerate a ```json fence around it.
 */
export function parseRecipeJson(text) {
    const fenced = /```(?:json)?([\s\S]+?)```/im.exec(text ?? '');
    let json;
    try {
        json = JSON.parse(fenced ? fenced[1] : text);
    } catch {
        throw new Error('AI response not valid JSON');
    }

    if (!json || !json.name) {
        throw new Error(`AI request failed: invalid JSON response`);
    }

    return json;
}

