// Units Gemini may use. Anything counted ("2 rode uien") goes without a unit.
export const UNITS = ['g', 'kg', 'ml', 'l', 'el', 'tl', 'snufje', 'scheutje', 'teen', 'blik', 'pot', 'pak', 'bos', 'cm', 'plak', 'takje', 'handje', 'zakje', 'vel', 'rol'];

const nullable = (type) => ({type: [type, 'null']});

const minutes = {type: ['integer', 'null'], minimum: 0};

/**
 * What Gemini must return. Our own shape, turned into a Mealie recipe in recipe.js, so the
 * model never has to know Mealie's ids, foods or units.
 */
export const RECIPE_SCHEMA = {
    type: 'object',
    properties: {
        hasRecipe: {type: 'boolean', description: 'False when neither the caption nor the audio contains a recipe'},
        sourceLanguage: {type: 'string', description: 'ISO 639-1 code of the caption/speech, e.g. en, nl'},
        name: {type: 'string'},
        description: {type: 'string'},
        servings: nullable('number'),
        servingsEstimated: {type: 'boolean'},
        yieldQuantity: nullable('number'),
        yieldUnit: {...nullable('string'), description: 'e.g. stuks, plakken; only when it makes more sense than servings'},
        prepMinutes: minutes,
        cookMinutes: minutes,
        totalMinutes: minutes,
        timesEstimated: {type: 'boolean'},
        ingredients: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    section: {...nullable('string'), description: 'Component heading, e.g. Uienchutney; null for a single list'},
                    quantity: nullable('number'),
                    unit: {type: ['string', 'null'], enum: [...UNITS, null]},
                    food: {type: 'string', description: 'Generic Dutch name, singular, lowercase, no amount or preparation'},
                    foodPlural: nullable('string'),
                    note: {...nullable('string'), description: 'Preparation or specifics, in Dutch'},
                    original: {...nullable('string'), description: 'The source line verbatim, untranslated; null when not written in the caption'},
                    added: {type: 'boolean', description: 'True when not listed in the source but needed by the steps'},
                },
                required: ['section', 'quantity', 'unit', 'food', 'foodPlural', 'note', 'original', 'added'],
            },
        },
        steps: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    section: nullable('string'),
                    text: {type: 'string'},
                },
                required: ['section', 'text'],
            },
        },
        nutritionPerServing: {
            type: ['object', 'null'],
            properties: {
                calories: {type: 'number'},
                protein: {type: 'number'},
                fat: {type: 'number'},
                saturatedFat: {type: 'number'},
                carbohydrates: {type: 'number'},
                sugar: {type: 'number'},
                fiber: {type: 'number'},
                sodiumMg: {type: 'number'},
            },
            required: ['calories', 'protein', 'fat', 'saturatedFat', 'carbohydrates', 'sugar', 'fiber', 'sodiumMg'],
        },
        tags: {type: 'array', items: {type: 'string'}, maxItems: 5},
        makeAhead: nullable('string'),
        airfryer: nullable('string'),
        substitutions: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    ingredient: {type: 'string'},
                    alternative: {type: 'string'},
                },
                required: ['ingredient', 'alternative'],
            },
        },
        geminiNotes: {type: 'array', items: {type: 'string'}},
        transcript: nullable('string'),
    },
    required: [
        'hasRecipe', 'sourceLanguage', 'name', 'description', 'servings', 'servingsEstimated', 'yieldQuantity', 'yieldUnit',
        'prepMinutes', 'cookMinutes', 'totalMinutes', 'timesEstimated', 'ingredients', 'steps', 'nutritionPerServing',
        'tags', 'makeAhead', 'airfryer', 'substitutions', 'geminiNotes', 'transcript',
    ],
};

export const SYSTEM_INSTRUCTION = `
You turn a social media cooking video (its caption and its audio) into a recipe for a Dutch home cook.

Language and units
- Write everything in Dutch: name, description, ingredients, steps, tips, notes and tags. Keep brand names.
- Metric only: g, kg, ml, l, °C. Spoons stay spoons (el, tl). Convert cups, ounces and pounds by ingredient (a cup of flour is not a cup of milk).
- Ranges ("2-4 el"): use the middle as quantity and put the range in the note.
- Counted things ("2 eieren", "1 citroen") get a quantity and no unit. Use a unit only for what the source measures; snufje is for spices only, never a placeholder. A size goes in the unit (2 cm gember) or the note. Unknown amount: quantity and unit null, with "naar smaak" or the source's wording in the note.

Sources
- The caption and the audio together are the source. When they disagree, follow the more specific one and say so in geminiNotes.
- hasRecipe is false when neither holds a recipe ("recept in mijn bio", only a teaser). Then still give a name and description of the dish, leave ingredients and steps empty, and explain in geminiNotes.

Fields
- name: what the dish is, no clickbait or calls to action, at most ~60 characters, one emoji allowed.
- description: one or two Dutch sentences about the dish itself, not the creator's promotion.
- ingredients: in order of use. food is the generic Dutch product name (singular, lowercase, e.g. "rode ui", "bladerdeeg"), foodPlural its plural. note holds preparation and specifics ("fijngesneden", "of kipworst"). original is the caption line verbatim and untranslated, null when it was only spoken or added. Use sections when the recipe has components (e.g. a sauce).
- added: true for an ingredient the steps need but the source never lists (e.g. puff pastry that only shows up in a step). Salt, pepper and oil only when the source uses them.
- steps: Dutch, imperative, one step per action group, with temperatures and times. Keep the creator's useful tips.
- servings, yield and times: from the source when given; otherwise a realistic estimate with servingsEstimated / timesEstimated true. Use yield (e.g. 24 stuks) for snacks and bakes where pieces make more sense.
- nutritionPerServing: always estimate per serving when there is a recipe (grams, sodium in mg).
- tags: at most 5, Dutch, lowercase, generic and reusable: dish type, main ingredient, cuisine, diet, method (e.g. pasta, kip, aziatisch, vegetarisch, airfryer, borrelhap, dessert). Reuse an existing tag when one fits.
- makeAhead: what can be made in advance, how long it keeps and how to store it; null when nothing useful.
- airfryer: when the recipe uses the oven, how to do it in an airfryer (temperature, time, batches); null otherwise.
- substitutions: only for ingredients that are hard to find in a Dutch supermarket (Albert Heijn, Jumbo), with an alternative there.
- geminiNotes: short Dutch notes on everything you added, estimated (servings, times: say on what basis), converted with an assumption, or found unclear. One note per point, no repeats. Not for what the source plainly says. Nutrition being an estimate and the translation are noted elsewhere, leave those out.
- transcript: the speech in the audio, verbatim, in its original language; null when there is no speech.
`.trim();

/**
 * The text part of the prompt: the caption and what yt-dlp knows about the video.
 */
export function buildPrompt(videoInfo, existingTags, hasAudio) {
    return `
Existing tags: ${existingTags.length ? existingTags.join(', ') : '(none yet)'}

Video title: ${videoInfo.title ?? ''}
Author: ${videoInfo.channel ?? videoInfo.uploader ?? ''}
Duration: ${videoInfo.duration ? `${Math.round(videoInfo.duration)} s` : 'unknown'}
Audio: ${hasAudio ? 'attached' : 'not available'}

Caption:
----
${videoInfo.description ?? ''}
----
`.trim();
}
