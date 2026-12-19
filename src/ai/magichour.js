import { getExtFromMime, sleep } from '../util/index.js';
import { config } from '../config.js';

// Shared Magic Hour AI image editor. Used by the `editimage` plugin and by the
// `lev_photo` agent tool, so both go through the same keys and the same flow.

const apiKeys = config.magicHour.keys;
let keyIndex = 0;

export const hasMagicHourKeys = () => apiKeys.length > 0;

async function uploadToMagicHour(currentKey, buffer, mimetype) {
    const ext = getExtFromMime(mimetype || 'image/jpeg');

    const urlRes = await fetch('https://api.magichour.ai/v1/files/upload-urls', {
        method: 'POST',
        headers: {
            'accept': 'application/json',
            'authorization': `Bearer ${currentKey}`,
            'content-type': 'application/json'
        },
        body: JSON.stringify({ items: [{ type: 'image', extension: ext }] })
    });

    if (!urlRes.ok) {
        const err = await urlRes.json().catch(() => ({}));
        throw new Error(err.message || `Failed to request upload URL (${urlRes.status})`);
    }

    const urlData = await urlRes.json();
    const { upload_url, file_path } = urlData.items[0];

    const putRes = await fetch(upload_url, { method: 'PUT', body: buffer });
    if (!putRes.ok) {
        throw new Error(`Failed to upload to Magic Hour storage (${putRes.status})`);
    }

    return file_path;
}

/**
 * Edit an image with a text prompt.
 * @param {object} opts
 * @param {Buffer} opts.buffer     source image bytes
 * @param {string} opts.mimetype   source mimetype
 * @param {string} opts.prompt     edit prompt
 * @param {(projectId: string) => Promise<void>|void} [opts.onStarted]
 * @returns {Promise<string>} URL of the edited image
 * Throws on failure or timeout.
 */
export async function editImageWithPrompt({ buffer, mimetype, prompt, onStarted }) {
    if (apiKeys.length === 0) throw new Error('MAGICHOUR_KEY is not configured');

    const currentKey = apiKeys[keyIndex];
    keyIndex = (keyIndex + 1) % apiKeys.length;

    const filePath = await uploadToMagicHour(currentKey, buffer, mimetype);

    const initResponse = await fetch('https://api.magichour.ai/v1/ai-image-editor', {
        method: 'POST',
        headers: {
            'accept': 'application/json',
            'authorization': `Bearer ${currentKey}`,
            'content-type': 'application/json'
        },
        body: JSON.stringify({
            name: `Bot Edit - ${Date.now()}`,
            image_count: 1,
            model: 'flux-2-klein',
            aspect_ratio: 'auto',
            resolution: '640px',
            style: { prompt },
            assets: { image_file_paths: [filePath] }
        })
    });

    if (!initResponse.ok) {
        const err = await initResponse.json().catch(() => ({}));
        throw new Error(err.message || `Init Error: ${initResponse.status}`);
    }

    const initData = await initResponse.json();
    const projectId = initData.id;

    if (onStarted) await onStarted(projectId);

    const maxAttempts = 15;
    for (let attempts = 0; attempts < maxAttempts; attempts++) {
        await sleep(5000);

        const checkResponse = await fetch(`https://api.magichour.ai/v1/image-projects/${projectId}`, {
            method: 'GET',
            headers: {
                'accept': 'application/json',
                'authorization': `Bearer ${currentKey}`
            }
        });

        if (!checkResponse.ok) continue;

        const checkData = await checkResponse.json();
        const status = checkData.status?.toLowerCase();

        if (status === 'complete') {
            const imageUrl = checkData.downloads?.[0]?.url || null;
            if (imageUrl) return imageUrl;
            throw new Error('Timed out. AI server is too busy.');
        } else if (status === 'error') {
            const reason = checkData.error?.message || checkData.error?.code || 'Unknown reason';
            throw new Error(`AI failed to render image: ${reason} (credits were auto-refunded).`);
        } else if (status === 'canceled') {
            throw new Error('Process was cancelled.');
        }
    }

    throw new Error('Timed out. AI server is too busy.');
}
