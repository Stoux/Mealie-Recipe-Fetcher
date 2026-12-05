// Notes we write ourselves; on a re-run these are replaced, any other note is kept
export const NOTE_TITLES = {
    gemini: '🤖 Door Gemini',
    makeAhead: '🤖 Vooraf',
    airfryer: '🤖 Airfryer',
    substitutions: '🤖 Vervangers',
    original: 'Originele tekst',
    transcript: '🤖 Transcript',
};

// Our unit codes as Mealie units: matched on abbreviation or name, created when missing
const UNIT_DEFINITIONS = {
    g: {name: 'gram', pluralName: 'gram', abbreviation: 'g'},
    kg: {name: 'kilogram', pluralName: 'kilogram', abbreviation: 'kg'},
    ml: {name: 'milliliter', pluralName: 'milliliter', abbreviation: 'ml'},
    l: {name: 'liter', pluralName: 'liter', abbreviation: 'l'},
    el: {name: 'eetlepel', pluralName: 'eetlepels', abbreviation: 'el'},
    tl: {name: 'theelepel', pluralName: 'theelepels', abbreviation: 'tl'},
    snufje: {name: 'snufje', pluralName: 'snufjes'},
    scheutje: {name: 'scheutje', pluralName: 'scheutjes'},
    teen: {name: 'teen', pluralName: 'tenen'},
    blik: {name: 'blik', pluralName: 'blikken'},
    pot: {name: 'pot', pluralName: 'potten'},
    pak: {name: 'pak', pluralName: 'pakken'},
    bos: {name: 'bos', pluralName: 'bossen'},
    cm: {name: 'centimeter', pluralName: 'centimeter', abbreviation: 'cm'},
    plak: {name: 'plak', pluralName: 'plakken'},
    takje: {name: 'takje', pluralName: 'takjes'},
    handje: {name: 'handje', pluralName: 'handjes'},
    zakje: {name: 'zakje', pluralName: 'zakjes'},
    vel: {name: 'vel', pluralName: 'vellen'},
    rol: {name: 'rol', pluralName: 'rollen'},
};

const key = (value) => (value ?? '').toString().trim().toLowerCase();

// Tags Gemini should neither see nor set, e.g. ones another tool manages
const IGNORED_TAG_PREFIXES = (process.env.IGNORED_TAG_PREFIXES || '').split(',').map(key).filter(Boolean);
const ignoredTag = (name) => IGNORED_TAG_PREFIXES.some(prefix => key(name).startsWith(prefix));

/**
 * Finds Mealie foods, units and tags by name, and creates the missing ones. A dry run creates
 * nothing and hands back `{id: null, name, new: true}` instead.
 */
export class Organizers {
    constructor(mealie, dryRun) {
        this.mealie = mealie;
        this.dryRun = dryRun;
        this.created = {foods: [], units: [], tags: []};
    }

    async load() {
        const [foods, units, tags] = await Promise.all([
            this.mealie.all('foods'),
            this.mealie.all('units'),
            this.mealie.all('organizers/tags'),
        ]);
        this.foods = index(foods, food => [food.name, food.pluralName, ...(food.aliases ?? []).map(alias => alias.name)]);
        this.units = index(units, unit => [unit.name, unit.pluralName, unit.abbreviation, ...(unit.aliases ?? []).map(alias => alias.name)]);
        this.tags = index(tags, tag => [tag.name, tag.slug]);
        this.tagNames = tags.map(tag => tag.name).filter(name => !ignoredTag(name));
    }

    async food(name, pluralName) {
        return this.find('foods', this.foods, [name, pluralName], {name: key(name), pluralName: pluralName ? key(pluralName) : null});
    }

    async unit(code) {
        const definition = UNIT_DEFINITIONS[code];
        if (!definition) {
            return null;
        }

        return this.find('units', this.units, [definition.abbreviation, definition.name, definition.pluralName], {
            ...definition,
            useAbbreviation: Boolean(definition.abbreviation),
        });
    }

    async tag(name) {
        return this.find('tags', this.tags, [name], {name: key(name)}, 'organizers/tags');
    }

    async find(type, lookup, names, data, path = type) {
        for (const name of names) {
            const found = lookup.get(key(name));
            if (found) {
                return found;
            }
        }

        const made = this.dryRun ? {id: null, ...data, new: true} : await this.mealie.create(path, data);
        this.created[type].push(data.name);
        for (const name of names) {
            if (name) {
                lookup.set(key(name), made);
            }
        }

        return made;
    }
}

function index(items, namesOf) {
    const lookup = new Map();
    for (const item of items) {
        for (const name of namesOf(item)) {
            if (name && !lookup.has(key(name))) {
                lookup.set(key(name), item);
            }
        }
    }

    return lookup;
}

// Mealie keeps nutrition as strings but reads them as numbers: no decimal comma
const whole = (value) => Number.isFinite(value) ? `${Math.round(value)}` : null;

const formatNumber = (value) => Number.isInteger(value) ? `${value}` : `${Math.round(value * 100) / 100}`.replace('.', ',');

const duration = (minutes) => minutes ? (minutes >= 60 ? `${Math.floor(minutes / 60)} uur${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`) : null;

function display(quantity, unit, food, note) {
    const plural = quantity !== null && quantity > 1;
    const unitName = unit ? (unit.useAbbreviation && unit.abbreviation ? unit.abbreviation : (plural && unit.pluralName) || unit.name) : null;
    const foodName = food ? ((plural && !unit && food.pluralName) || food.name) : null;
    const text = [quantity ? formatNumber(quantity) : null, unitName, foodName].filter(Boolean).join(' ');

    return note ? `${text}, ${note}` : text;
}

/**
 * Builds the Mealie fields from Gemini's answer. Name, slug, image and orgURL are the caller's.
 *
 * @param {object} result Gemini's JSON, see RECIPE_SCHEMA
 * @param {Organizers} organizers
 * @param {object} videoInfo yt-dlp's details
 */
export async function toMealie(result, organizers, videoInfo) {
    const recipeIngredient = [];
    let section = null;
    for (const ingredient of result.ingredients ?? []) {
        const unit = await organizers.unit(ingredient.unit);
        const food = ingredient.food ? await organizers.food(ingredient.food, ingredient.foodPlural) : null;
        const title = ingredient.section && ingredient.section !== section ? ingredient.section : null;
        section = ingredient.section ?? section;
        recipeIngredient.push({
            title,
            quantity: ingredient.quantity ?? 0,
            unit: unit ? pick(unit) : null,
            food: food ? pick(food) : null,
            note: ingredient.note ?? '',
            originalText: ingredient.original ?? null,
            display: display(ingredient.quantity, unit, food, ingredient.note),
        });
    }

    let stepSection = null;
    const recipeInstructions = (result.steps ?? []).map(step => {
        const title = step.section && step.section !== stepSection ? step.section : '';
        stepSection = step.section ?? stepSection;
        return {title, summary: '', text: step.text, ingredientReferences: []};
    });

    const tags = [];
    for (const name of (result.tags ?? []).map(key).filter(name => name && !ignoredTag(name)).slice(0, 5)) {
        tags.push(pick(await organizers.tag(name)));
    }

    const nutrition = result.nutritionPerServing;

    return {
        description: result.description,
        recipeServings: result.servings ?? 0,
        recipeYieldQuantity: result.yieldQuantity ?? 0,
        recipeYield: result.yieldUnit ?? '',
        prepTime: duration(result.prepMinutes),
        performTime: duration(result.cookMinutes),
        totalTime: duration(result.totalMinutes),
        recipeIngredient,
        recipeInstructions,
        nutrition: nutrition ? {
            calories: whole(nutrition.calories),
            proteinContent: whole(nutrition.protein),
            fatContent: whole(nutrition.fat),
            saturatedFatContent: whole(nutrition.saturatedFat),
            carbohydrateContent: whole(nutrition.carbohydrates),
            sugarContent: whole(nutrition.sugar),
            fiberContent: whole(nutrition.fiber),
            sodiumContent: whole(nutrition.sodiumMg),
        } : null,
        tags,
        notes: buildNotes(result, videoInfo),
    };
}

function pick(item) {
    const {id, name, slug, pluralName, abbreviation, useAbbreviation} = item;

    return Object.fromEntries(Object.entries({id, name, slug, pluralName, abbreviation, useAbbreviation}).filter(([, value]) => value !== undefined));
}

/**
 * What Gemini made up is kept apart from the recipe: one note listing it, the tips under a
 * 🤖 title, and the caption verbatim to check against.
 */
export function buildNotes(result, videoInfo) {
    const geminiLines = [...(result.geminiNotes ?? [])];
    const added = (result.ingredients ?? []).filter(ingredient => ingredient.added).map(ingredient => ingredient.food);
    if (added.length) {
        geminiLines.push(`Aangevuld (niet in de bron): ${added.join(', ')}`);
    }
    if (result.nutritionPerServing) {
        geminiLines.push('Voedingswaarden per portie zijn een schatting');
    }
    if (result.sourceLanguage && result.sourceLanguage !== 'nl') {
        geminiLines.push(`Vertaald uit het ${languageName(result.sourceLanguage)}, inclusief titel en stappen`);
    }
    if (!result.hasRecipe) {
        geminiLines.unshift('Geen recept gevonden in de post, alleen een beschrijving');
    }

    const notes = [];
    if (geminiLines.length) {
        notes.push({title: NOTE_TITLES.gemini, text: geminiLines.map(line => `- ${line}`).join('\n')});
    }
    if (result.makeAhead) {
        notes.push({title: NOTE_TITLES.makeAhead, text: result.makeAhead});
    }
    if (result.airfryer) {
        notes.push({title: NOTE_TITLES.airfryer, text: result.airfryer});
    }
    if (result.substitutions?.length) {
        notes.push({title: NOTE_TITLES.substitutions, text: result.substitutions.map(item => `- ${item.ingredient}: ${item.alternative}`).join('\n')});
    }
    if (videoInfo.description?.trim()) {
        notes.push({title: NOTE_TITLES.original, text: videoInfo.description.trim()});
    }
    if (result.transcript?.trim()) {
        notes.push({title: NOTE_TITLES.transcript, text: result.transcript.trim()});
    }

    return notes;
}

function languageName(code) {
    try {
        return new Intl.DisplayNames(['nl'], {type: 'language'}).of(code) ?? code;
    } catch {
        return code;
    }
}

/**
 * One line for the push: size, time and what Gemini filled in itself.
 */
export function summarize(result) {
    const parts = [];
    if (!result.hasRecipe) {
        parts.push('Geen recept in de post, alleen een stub');
    }
    if (result.yieldQuantity && result.yieldUnit) {
        parts.push(`${formatNumber(result.yieldQuantity)} ${result.yieldUnit}`);
    } else if (result.servings) {
        parts.push(`${formatNumber(result.servings)} porties`);
    }
    const time = duration(result.totalMinutes);
    if (time) {
        parts.push(time);
    }
    if (result.ingredients?.length) {
        parts.push(`${result.ingredients.length} ingrediënten`);
    }

    const filled = [];
    const added = (result.ingredients ?? []).filter(ingredient => ingredient.added).length;
    if (added) {
        filled.push(`${added} ingrediënt${added === 1 ? '' : 'en'} aangevuld`);
    }
    if (result.servingsEstimated || result.timesEstimated) {
        filled.push([result.servingsEstimated && 'porties', result.timesEstimated && 'tijden'].filter(Boolean).join(' en ') + ' geschat');
    }

    return [parts.join(' · '), filled.length ? `Gemini: ${filled.join(', ')}` : null].filter(Boolean).join('\n');
}
