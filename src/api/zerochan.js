const BASE_URL = 'https://www.zerochan.net';
const DEFAULT_UA = 'Levatain-MD - Foxy';

export class ZerochanError extends Error {
    constructor(message, status = 0, body = null) {
        super(message);
        this.name = 'ZerochanError';
        this.status = status;
        this.body = body;
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function decodeEntities(str) {
    return String(str || '')
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&times;/g, '×');
}

function parseLooseJson(text) {
    const raw = String(text || '').trim();
    if (!raw) throw new ZerochanError('Respons kosong', 502);
    try {
        return JSON.parse(raw);
    } catch {}

    let body = raw.replace(/^\{\s*\{/, '{');
    const htmlAt = body.search(/<[a-z!/]/i);
    const candidates = [];
    if (htmlAt > 0) {
        const before = body.slice(0, htmlAt).trim();
        candidates.push(before);
        const lastBrace = before.lastIndexOf('}');
        if (lastBrace > 0) candidates.push(before.slice(0, lastBrace + 1));
    } else {
        candidates.push(body);
    }
    for (const cand of candidates) {
        try {
            return JSON.parse(cand);
        } catch {}
    }
    throw new ZerochanError('Respons JSON tidak bisa dibaca', 502, raw.slice(0, 300));
}

function encodeTag(tag) {
    return encodeURIComponent(String(tag).trim()).replace(/%20/g, '%20');
}

function normalizeDetail(data) {
    if (!data || typeof data !== 'object') return null;
    return {
        id: data.id != null ? String(data.id) : '',
        primary: data.primary || '',
        tags: Array.isArray(data.tags) ? data.tags : [],
        width: Number(data.width) || 0,
        height: Number(data.height) || 0,
        size: Number(data.size) || 0,
        hash: data.hash || data.md5 || '',
        small: data.small || '',
        medium: data.medium || '',
        large: data.large || '',
        full: data.full || '',
        pageUrl: data.id != null ? `${BASE_URL}/${data.id}` : ''
    };
}

function normalizeListItem(item) {
    if (!item || typeof item !== 'object') return null;
    const id = item.id != null ? String(item.id) : '';
    return {
        id,
        tag: item.tag || '',
        tags: Array.isArray(item.tags) ? item.tags : [],
        thumbnail: item.thumbnail || '',
        source: item.source || '',
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        md5: item.md5 || '',
        pageUrl: id ? `${BASE_URL}/${id}` : '',
        full: item.full || ''
    };
}

function parseHtmlList(html, page = 1) {
    const items = [];
    const liRe = /<li[^>]*\bdata-id="(\d+)"[^>]*>([\s\S]*?)<\/li>/g;
    let m;
    while ((m = liRe.exec(html)) !== null) {
        const id = m[1];
        const block = m[2];
        const imgTag = block.match(/<img\b[^>]*>/i)?.[0] || '';
        const thumbnail = imgTag.match(/\bdata-src="([^"]+)"/i)?.[1] || imgTag.match(/\bsrc="([^"]+)"/i)?.[1] || '';
        const alt = decodeEntities(imgTag.match(/\balt="([^"]*)"/i)?.[1] || '');
        const title = decodeEntities(imgTag.match(/\btitle="([^"]*)"/i)?.[1] || '');
        const tagLink = block.match(/<p>\s*<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/i);
        const titleLine = title.split('\n')[0] || '';
        const dims = titleLine.match(/(\d+)\s*[×x]\s*(\d+)/i);
        const sizeKb = titleLine.match(/(\d+)\s*kb/i);
        const fmt = titleLine.match(/\b(png|jpe?g|webp|avif|gif)\b/i);
        const favs = block.match(/class="fav"[^>]*>[\s\S]*?<b[^>]*>(\d+)<\/b>/i);
        const parts = title.split('\n');
        const uploader = parts.length >= 3 ? parts[2].replace(/^Uploaded by\s*/i, '').trim() : '';

        items.push({
            id,
            tag: alt,
            tagSlug: tagLink ? decodeEntities(tagLink[1]) : '',
            tags: alt ? [alt] : [],
            thumbnail,
            width: dims ? Number(dims[1]) : 0,
            height: dims ? Number(dims[2]) : 0,
            sizeKb: sizeKb ? Number(sizeKb[1]) : 0,
            format: fmt ? fmt[1].toLowerCase() : '',
            favorites: favs ? Number(favs[1]) : 0,
            uploader,
            source: '',
            md5: '',
            pageUrl: `${BASE_URL}/${id}`,
            full: ''
        });
    }
    return {
        items,
        page,
        hasNext: /rel="next"/i.test(html)
    };
}

async function fetchBufferWithTimeout(fetchImpl, url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { ...options, signal: controller.signal });
        const buf = Buffer.from(await res.arrayBuffer());
        return { res, buf };
    } finally {
        clearTimeout(timer);
    }
}

export class ZerochanClient {
    constructor({
        userAgent = DEFAULT_UA,
        minIntervalMs = 1100,
        timeoutMs = 20000,
        maxRetries = 2,
        fetch: fetchImpl = fetch
    } = {}) {
        this.userAgent = userAgent;
        this.minIntervalMs = Math.max(0, Number(minIntervalMs) || 0);
        this.timeoutMs = Number(timeoutMs) || 20000;
        this.maxRetries = Math.max(0, Number(maxRetries) || 0);
        this._fetch = fetchImpl;
        this._queue = Promise.resolve();
        this._lastRequestAt = 0;
    }

    _waitTurn() {
        const run = async () => {
            const wait = this._lastRequestAt + this.minIntervalMs - Date.now();
            if (wait > 0) await sleep(wait);
            this._lastRequestAt = Date.now();
        };
        const p = this._queue.then(run, run);
        this._queue = p.catch(() => {});
        return p;
    }

    _headers(accept, extra = {}) {
        return {
            'user-agent': this.userAgent,
            accept,
            'accept-language': 'en-US,en;q=0.9,id;q=0.8',
            ...extra
        };
    }

    async _request(
        url,
        {
            accept = 'application/json,text/html,*/*',
            headers = {},
            as = 'text',
            timeoutMs = this.timeoutMs,
            maxRetries = this.maxRetries
        } = {}
    ) {
        let lastError = null;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            await this._waitTurn();
            let res;
            let buf;
            try {
                ({ res, buf } = await fetchBufferWithTimeout(
                    this._fetch,
                    url,
                    { method: 'GET', headers: this._headers(accept, headers), redirect: 'follow' },
                    timeoutMs
                ));
            } catch (e) {
                lastError = new ZerochanError(
                    e?.name === 'AbortError'
                        ? 'Request Zerochan timeout'
                        : `Gagal menghubungi Zerochan: ${e?.message || e}`,
                    0
                );
                if (attempt < maxRetries) {
                    await sleep(1200 * (attempt + 1));
                    continue;
                }
                throw lastError;
            }

            const textBody =
                as === 'buffer' && /^image\//i.test(res.headers.get('content-type') || '') ? '' : buf.toString('utf8');

            if (res.status === 503 && /Checking browser/i.test(textBody)) {
                throw new ZerochanError(
                    'Zerochan meminta verifikasi browser (Checking browser). Coba lagi nanti atau pakai User-Agent proyek yang jelas.',
                    503
                );
            }

            const hasJsonList = /"items"\s*:/.test(textBody);
            const retryable = res.status === 429 || res.status >= 500;
            if (retryable && attempt < maxRetries && !hasJsonList && !/thumbs2/.test(textBody)) {
                lastError = new ZerochanError(`Zerochan error (${res.status})`, res.status, textBody.slice(0, 300));
                await sleep(1500 * (attempt + 1));
                continue;
            }

            const okWithList = hasJsonList || /thumbs2/.test(textBody) || /data-id="\d+"/.test(textBody);
            if (!res.ok && !((res.status === 404 || res.status === 500) && okWithList)) {
                throw new ZerochanError(`Request Zerochan gagal (${res.status})`, res.status, textBody.slice(0, 300));
            }

            return as === 'buffer'
                ? { buffer: buf, contentType: res.headers.get('content-type') || '', status: res.status, url: res.url }
                : { text: textBody, status: res.status, url: res.url };
        }
        throw lastError || new ZerochanError('Request Zerochan gagal', 0);
    }

    async _getJson(url) {
        const { text } = await this._request(url, { accept: 'application/json,*/*' });
        return parseLooseJson(text);
    }

    async suggestTags(query) {
        const q = String(query || '').trim();
        if (!q) return [];
        const { text } = await this._request(`${BASE_URL}/suggest?q=${encodeURIComponent(q)}`, {
            accept: 'text/html,*/*'
        });
        return text
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean)
            .map(line => {
                const [name = '', type = '', count = ''] = line.split('|');
                return { name: name.trim(), type: type.trim(), count: count.trim() };
            });
    }

    async getImage(id) {
        const clean = String(id ?? '').replace(/[^\d]/g, '');
        if (!clean) throw new ZerochanError('id gambar wajib diisi', 400);
        const data = await this._getJson(`${BASE_URL}/${clean}?json`);
        const detail = normalizeDetail(data);
        if (!detail || !detail.id) throw new ZerochanError('Gambar tidak ditemukan', 404, data);
        return detail;
    }

    async getImages(ids) {
        const out = [];
        for (const id of ids || []) {
            out.push(await this.getImage(id));
        }
        return out;
    }

    async getTagImages(tags, opts = {}) {
        const list = (Array.isArray(tags) ? tags : [tags]).map(t => String(t || '').trim()).filter(Boolean);
        if (!list.length) return this.getAllImages(opts);
        const { page = 1, limit = 24, sort = 'fav', time, strict, dimension, color, random } = opts;
        const params = new URLSearchParams();
        params.set('json', '');
        params.set('p', String(Math.max(1, Number(page) || 1)));
        params.set('l', String(Math.min(250, Math.max(1, Number(limit) || 24))));
        if (random) params.set('s', 'random');
        else if (sort) params.set('s', String(sort));
        if (time !== undefined && time !== null && time !== '') params.set('t', String(time));
        if (dimension) params.set('d', String(dimension));
        if (color) params.set('c', String(color));
        if (strict) params.set('strict', '');
        const path = list.map(encodeTag).join(',');
        const query = params
            .toString()
            .replace(/json=&?/, 'json&')
            .replace(/&$/, '');
        const data = await this._getJson(`${BASE_URL}/${path}?${query}`);
        const items = (Array.isArray(data?.items) ? data.items : []).map(normalizeListItem).filter(Boolean);
        return { items, page: Number(page) || 1, hasNext: items.length >= Number(limit) || Boolean(data?.hasNext) };
    }

    async getAllImages(opts = {}) {
        const { page = 1, limit = 24, sort, time, dimension, color, random } = opts;
        const params = new URLSearchParams();
        params.set('p', String(Math.max(1, Number(page) || 1)));
        params.set('l', String(Math.min(250, Math.max(1, Number(limit) || 24))));
        params.set('json', '');
        if (random) params.set('s', 'random');
        else if (sort && sort !== 'fav') params.set('s', String(sort));
        if (time !== undefined && time !== null && time !== '') params.set('t', String(time));
        if (dimension) params.set('d', String(dimension));
        if (color) params.set('c', String(color));
        const query = params
            .toString()
            .replace(/json=&?/, 'json&')
            .replace(/&$/, '');
        const data = await this._getJson(`${BASE_URL}/?${query}`);
        const items = (Array.isArray(data?.items) ? data.items : []).map(normalizeListItem).filter(Boolean);
        return { items, page: Number(page) || 1, hasNext: items.length >= Number(limit) };
    }

    async search(query, opts = {}) {
        const q = String(query || '').trim();
        if (!q) return this.getAllImages(opts);
        const page = Math.max(1, Number(opts.page) || 1);
        const { text } = await this._request(`${BASE_URL}/search?q=${encodeURIComponent(q)}&p=${page}`, {
            accept: 'text/html,*/*'
        });
        const parsed = parseHtmlList(text, page);
        const limit = Math.max(1, Number(opts.limit) || 0);
        if (limit && parsed.items.length > limit) {
            parsed.items = parsed.items.slice(0, limit);
            parsed.hasNext = true;
        }
        if (opts.enrich) {
            await this._enrichItems(parsed.items);
        }
        return parsed;
    }

    async _enrichItems(items) {
        for (const item of items) {
            try {
                const detail = await this.getImage(item.id);
                Object.assign(item, detail, {
                    thumbnail: item.thumbnail || detail.medium,
                    tag: item.tag || detail.primary,
                    favorites: item.favorites,
                    uploader: item.uploader
                });
            } catch {}
        }
        return items;
    }

    async searchFull(opts = {}) {
        const { enrich = true, ...rest } = opts;
        let result;
        if (rest.tags) {
            result = await this.getTagImages(rest.tags, rest);
        } else if (rest.query) {
            result = await this.search(rest.query, { ...rest, enrich: false });
            if (!result.items.length) {
                const suggestions = await this.suggestTags(rest.query).catch(() => []);
                const best = suggestions.find(s => s.type !== 'Meta');
                if (best) result = await this.getTagImages(best.name, rest);
            }
        } else {
            result = await this.getAllImages(rest);
        }
        if (enrich) await this._enrichItems(result.items);
        return result;
    }

    async downloadImage(target, opts = {}) {
        const quality = opts.quality || 'full';
        let url = '';
        let id = '';
        if (typeof target === 'string' && /^https?:\/\//i.test(target)) {
            url = target;
            id = target.match(/\.(\d+)\.(?:png|jpe?g|webp|avif|gif)/i)?.[1] || '';
        } else if (target && typeof target === 'object') {
            id = String(target.id || '');
            url = target[quality] || target.full || target.large || target.medium || target.small || '';
        } else {
            id = String(target ?? '').replace(/[^\d]/g, '');
            const detail = await this.getImage(id);
            url = detail[quality] || detail.full || detail.large || detail.medium || detail.small;
        }
        if (!url) throw new ZerochanError('URL gambar tidak ditemukan', 404);

        const headers = { referer: opts.referer || (id ? `${BASE_URL}/${id}` : `${BASE_URL}/`) };
        const { buffer, contentType } = await this._request(url, {
            accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            headers,
            as: 'buffer',
            timeoutMs: opts.timeoutMs || 40000,
            maxRetries: 1
        });
        if (!buffer?.length) throw new ZerochanError('Gambar kosong', 502);

        const extFromUrl = (url.match(/\.([a-z0-9]+)(?:$|\?)/i)?.[1] || '').toLowerCase();
        const extMap = {
            'image/png': 'png',
            'image/jpeg': 'jpg',
            'image/jpg': 'jpg',
            'image/webp': 'webp',
            'image/avif': 'avif',
            'image/gif': 'gif'
        };
        const mime = (contentType || '').split(';')[0].trim().toLowerCase();
        const ext = extFromUrl || extMap[mime] || 'jpg';
        const mimetype = mime || (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`);
        const baseName =
            decodeURIComponent((url.split('/').pop() || '').split('?')[0]) || `zerochan-${id || Date.now()}.${ext}`;
        const fileName = baseName.includes('.') ? baseName : `${baseName}.${ext}`;
        return { buffer, mimetype, fileName, size: buffer.length, url, id };
    }

    async getFullImage(id, opts = {}) {
        const detail = await this.getImage(id);
        const image = await this.downloadImage(detail.full || detail.large, {
            ...opts,
            referer: detail.pageUrl
        });
        return { ...detail, ...image, detail };
    }
}

let defaultClient = null;

export function getDefaultZerochanClient() {
    if (!defaultClient) defaultClient = new ZerochanClient();
    return defaultClient;
}

export const suggestTags = (...args) => getDefaultZerochanClient().suggestTags(...args);
export const getImage = (...args) => getDefaultZerochanClient().getImage(...args);
export const getImages = (...args) => getDefaultZerochanClient().getImages(...args);
export const getTagImages = (...args) => getDefaultZerochanClient().getTagImages(...args);
export const getAllImages = (...args) => getDefaultZerochanClient().getAllImages(...args);
export const searchFull = (...args) => getDefaultZerochanClient().searchFull(...args);
export const downloadImage = (...args) => getDefaultZerochanClient().downloadImage(...args);
export const getFullImage = (...args) => getDefaultZerochanClient().getFullImage(...args);
