import { sleep } from '../util/utils.js';
import { logger } from '../util/logger.js';

const BASE = 'https://www.techgrapple.com';
const HEADERS = {
    accept: '*/*',
    origin: BASE,
    referer: `${BASE}/online-tools/free-ai-text-to-image-generation-with-flux-1-1/`,
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
};
// Urutan coba: tercepat dulu. Model non-gated diutamakan, schnell jadi cadangan terakhir.
const MODELS = ['sana-sprint', 'flux2-klein', 'qwen-image-flash', 'z-image-turbo', 'schnell'];
const MODEL_BUDGET_MS = 20000;

async function readJson(res, label) {
    const raw = await res.text();
    try {
        return JSON.parse(raw);
    } catch {
        throw new Error(`${label}_NOT_JSON (${res.status}): ${raw.slice(0, 120)}`);
    }
}

async function submit({ model, prompt, width, height }) {
    const form = new FormData();
    const fields = { model, prompt, width, height, guidance: 0, seed_type: 'random', seed_value: '' };
    for (const [k, v] of Object.entries(fields)) form.append(k, String(v));

    const res = await fetch(`${BASE}/flux-image/generate`, { method: 'POST', headers: HEADERS, body: form, signal: AbortSignal.timeout(15000) });
    const data = await readJson(res, 'GENERATE');
    if (!data.task_id) throw new Error(`NO_TASK_ID: ${JSON.stringify(data).slice(0, 120)}`);
    return data.task_id;
}

async function toBuffer(image) {
    if (typeof image !== 'string') throw new Error('IMAGE_FORMAT_UNKNOWN');
    if (/^https?:\/\//i.test(image)) {
        const res = await fetch(image, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`DOWNLOAD_FAILED: ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
    }
    return Buffer.from(image.replace(/^data:[^,]*,/, ''), 'base64');
}

async function runModel(opts) {
    const started = Date.now();
    const taskId = await submit(opts);

    while (Date.now() - started < MODEL_BUDGET_MS) {
        await sleep(1000);
        const res = await fetch(`${BASE}/flux-image/status/${taskId}`, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
        const result = await readJson(res, 'STATUS');
        if (result.status === 'done') {
            const buffer = await toBuffer(result.image);
            if (buffer.length < 1000) throw new Error('IMAGE_TOO_SMALL');
            return buffer;
        }
        if (result.status === 'failed') throw new Error('GENERATION_FAILED');
    }
    throw new Error('GENERATION_TIMEOUT');
}

export async function generateTechgrapple(prompt, { width = 1024, height = 768 } = {}) {
    let lastError;
    for (const model of MODELS) {
        const started = Date.now();
        try {
            const buffer = await runModel({ model, prompt, width, height });
            logger.info(`[imagine] ${model} selesai dalam ${Date.now() - started} ms`);
            return buffer;
        } catch (e) {
            lastError = e;
            logger.warn(`[imagine] ${model} gagal: ${e.message}`);
        }
    }
    throw lastError;
}
