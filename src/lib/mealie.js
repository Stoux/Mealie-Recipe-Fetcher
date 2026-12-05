import axios from "axios";

export class Mealie {

    constructor(host, token) {
        this.api = axios.create({
            baseURL: host + '/api/',
            headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            }
        })
    }

    /**
     * @param url
     * @returns {Promise<string|null>} Slug of the recipe imported from that URL, if any
     */
    async findRecipeByUrl(url) {
        const response = await this.api.get('recipes', {
            params: {
                queryFilter: `orgURL = "${url.replaceAll('"', '\\"')}"`,
                perPage: 10,
            }
        });

        return response.data.items.find(item => item.orgURL === url)?.slug ?? null;
    }

    /**
     * @returns {Promise<string>} Slug of the new, empty recipe
     */
    async createRecipe(name) {
        const response = await this.api.post('recipes', { name });

        return response.data;
    }

    async getRecipe(slug) {
        const response = await this.api.get(`recipes/${slug}`);

        return response.data;
    }

    async updateRecipe(slug, data) {
        const response = await this.api.patch(`recipes/${slug}`, data);

        return response.data;
    }

    /**
     * Let Mealie download the image itself
     */
    async scrapeImage(slug, url) {
        await this.api.post(`recipes/${slug}/image`, { url });
    }

    /**
     * @param {'foods'|'units'|'organizers/tags'} path
     * @returns {Promise<object[]>}
     */
    async all(path) {
        const response = await this.api.get(path, { params: { perPage: -1 } });

        return response.data.items;
    }

    /**
     * @param {'foods'|'units'|'organizers/tags'} path
     */
    async create(path, data) {
        const response = await this.api.post(path, data);

        return response.data;
    }
}
