import { getArgs } from '../../src/util/index.js';
import { msg } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';

class DirpyError extends Error {
    constructor(code, message, status = null) {
        super(message);
        this.name = 'DirpyError';
        this.code = code;
        this.status = status;
    }
}

export default plugin('porn')
    .in('download')
    .desc('Download video from supported sites')
    .prefixOnly()
    .ai({
        trigger: 'User asks for adult video download links',
        examples: ['porn url video dewasa', 'download video porno ini'],
        args: { url: 'Adult video URL' },
    })
    .run(async (sock, { body, reply, typing, from, m }) => {
        const url = getArgs(body);
        if (!url) return reply(msg('need.url.porn'));

        await typing();
        await reply(msg('wait.video_info'));

        try {
            const data = await download(url, { type: 'video' });

            if (!data?.url) {
                return await reply(msg('fail.link'));
            }

            const caption = [
                data.title ? `🎬 *${data.title}*` : null,
                data.quality ? `📊 *Quality:* ${data.quality}` : null,
                data.duration ? `⏱️ *Duration:* ${data.duration}` : null,
            ].filter(Boolean).join('\n');

            await sock.sendMessage(
                from ?? m?.chat,
                {
                    video: { url: data.url },
                    mimetype: data.mimetype || 'video/mp4',
                    fileName: data.fileName || 'video.mp4',
                    caption,
                },
                { quoted: m }
            );
        } catch (e) {
            console.error(e);
            await reply(msg('fail.generic', { msg: e.message }));
        }
    });

const BASE = 'https://dirpy.com';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) =>
    s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
        if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
        const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return n <= 0x10ffff ? String.fromCodePoint(n) : m;
    });

function attrs(tag) {
    const out = {};
    const body = tag.replace(/^<[\w-]+/, '').replace(/\/?>$/, '');
    for (const m of body.matchAll(/([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
    }
    return out;
}

const TAG_ARGS = `(?:\\s(?:"[^"]*"|'[^']*'|[^'">])*)?>`;
const findTags = (html, name) =>
    [...html.matchAll(new RegExp(`<${name}${TAG_ARGS}`, 'gi'))].map((m) => ({
        attr: attrs(m[0]),
        index: m.index,
        raw: m[0],
    }));

function selectOptions(html, tag) {
    const start = tag.index + tag.raw.length;
    const end = html.indexOf('</select>', start);
    const inner = html.slice(start, end < 0 ? undefined : end);
    const out = [];
    let groupDisabled = false;
    const re = new RegExp(`<(/?)(optgroup|option)(?![\\w-])${TAG_ARGS}([^<]*)`, 'gi');
    for (const m of inner.matchAll(re)) {
        const [whole, close, name, text] = m;
        const a = attrs(whole.slice(0, whole.length - text.length));
        if (name.toLowerCase() === 'optgroup') {
            groupDisabled = !close && 'disabled' in a;
        } else if (!close) {
            const label = decode(text).trim();
            const value = (a.value ?? label).trim();
            if ('disabled' in a || groupDisabled || !value) continue;
            out.push({
                value,
                label,
                selected: 'selected' in a,
                premium: /premium/i.test(value + label) || label.endsWith('*'),
            });
        }
    }
    return out;
}

function parsePanel(html) {
    const byId = (id) => findTags(html, '[\\w-]+').find((t) => t.attr.id === id);
    const form = byId('downloadForm');
    const panel = byId('studioPanel');
    if (!form || !panel) {
        throw new DirpyError('LAYOUT_CHANGED', 'Panel Dirpy tidak ditemukan. Situs berubah atau media tidak didukung.');
    }
    const end = html.indexOf('</form>', form.index);
    const body = html.slice(form.index, end < 0 ? undefined : end);

    const fields = {};
    for (const { attr: a } of findTags(body, 'input')) {
        const type = (a.type ?? 'text').toLowerCase();
        if (!a.name || 'disabled' in a || ['button', 'submit', 'reset', 'file'].includes(type)) continue;
        if (['checkbox', 'radio'].includes(type) && !('checked' in a)) continue;
        fields[a.name] = a.value ?? '';
    }
    for (const m of body.matchAll(/<textarea([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
        const a = attrs(`<textarea${m[1]}>`);
        if (a.name) fields[a.name] = decode(m[2]);
    }
    for (const tag of findTags(body, 'select')) {
        const opts = selectOptions(body, tag);
        const chosen = opts.find((o) => o.selected) ?? opts[0];
        if (tag.attr.name && !('disabled' in tag.attr) && chosen) fields[tag.attr.name] = chosen.value;
    }
    if (!fields.csrf_token || !fields.video_url || !fields.video_id) {
        throw new DirpyError('LAYOUT_CHANGED', 'Data formulir Dirpy tidak lengkap.');
    }

    const options = (id) => {
        const tag = byId(id);
        return tag ? selectOptions(html, tag).map(({ selected, ...o }) => o) : [];
    };
    const value = (id) => byId(id)?.attr.value;
    const duration = panel.attr['data-duration-readable']?.trim() || value('endTime') || null;
    const parts = /^(\d+:){1,2}\d+$/.test(duration ?? '') ? duration.split(':').map(Number) : null;

    return {
        fields,
        info: {
            title: value('filename') || value('formTitle') || value('title') || null,
            duration,
            durationSeconds: parts ? parts.reduce((total, n) => total * 60 + n, 0) : null,
            thumbnail: byId('fallback-thumbnail')?.attr.src || byId('media-player')?.attr.poster || null,
            bitrates: options('audioBitrate'),
            audioFormats: options('audioCodec'),
            qualities: options('videoQuality'),
            videoFormats: options('videoFormat'),
            highestFreeQuality: value('highestFreeVidQuality') || null,
        },
    };
}

function createSession(signal) {
    const jar = new Map();
    return async function request(path, { method = 'GET', form, csrf, allowRedirect = false } = {}) {
        const headers = {
            'User-Agent': UA,
            Accept: 'text/html,application/json;q=0.9,*/*;q=0.5',
            'Accept-Language': 'en-US,en;q=0.9',
            Origin: BASE,
            Referer: `${BASE}/studio`,
        };
        if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        if (csrf) headers['X-CSRFToken'] = csrf;
        let body;
        if (form) {
            body = new FormData();
            for (const [k, v] of Object.entries(form)) body.append(k, v);
        }
        const res = await fetch(BASE + path, { method, headers, body, signal, redirect: 'manual' });
        for (const line of res.headers.getSetCookie?.() ?? []) {
            const pair = line.split(';')[0];
            const i = pair.indexOf('=');
            if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
        }
        const s = res.status;
        if (s === 429) throw new DirpyError('RATE_LIMIT', 'Dirpy membatasi permintaan, coba lagi nanti.', s);
        if (s === 401 || s === 403) throw new DirpyError('BLOCKED', 'Dirpy menolak permintaan (verifikasi browser/login).', s);
        if (s >= 400) throw new DirpyError('HTTP_ERROR', `Dirpy mengembalikan HTTP ${s}.`, s);
        if (s >= 300) {
            if (!allowRedirect) throw new DirpyError('UNEXPECTED_REDIRECT', 'Dirpy mengalihkan permintaan.', s);
            return { status: s, location: res.headers.get('location') };
        }
        const text = await res.text();
        let json = null;
        if ((res.headers.get('content-type') ?? '').includes('json')) {
            try {
                json = JSON.parse(text);
            } catch {
                throw new DirpyError('BAD_RESPONSE', 'JSON dari Dirpy rusak.', s);
            }
            const type = String(json?.type ?? '').toLowerCase();
            if (['error', 'premium', 'pro'].includes(type) || s === 201) {
                const message = String(json?.message ?? 'Dirpy menolak permintaan.').replace(/<[^>]*>/g, ' ').trim();
                throw new DirpyError(type === 'premium' || type === 'pro' ? 'PREMIUM_REQUIRED' : 'REJECTED', message, s);
            }
        }
        return { status: s, text, json };
    };
}

async function run(url, timeout, task) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        throw new DirpyError('INVALID_URL', 'URL tidak valid.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new DirpyError('INVALID_URL', 'Gunakan URL http/https.');
    }
    const signal = AbortSignal.timeout(timeout);
    const request = createSession(signal);
    try {
        const query = new URLSearchParams({ url: parsed.href });
        await request(`/studio?${query}`);
        const res = await request(`/studio/panel?${query}`);
        if (res.json) throw new DirpyError('BAD_RESPONSE', 'Dirpy tidak mengembalikan panel HTML.');
        return await task(request, parsePanel(res.text), signal);
    } catch (err) {
        if (err instanceof DirpyError) throw err;
        if (signal.aborted) throw new DirpyError('TIMEOUT', 'Proses melewati batas waktu.');
        throw new DirpyError('NETWORK_ERROR', `Gagal menghubungi Dirpy: ${err.message}`);
    }
}

export function getInfo(url, { timeout = 60_000 } = {}) {
    return run(url, timeout, async (_request, { info }) => info);
}

async function download(
    url,
    {
        type = 'video',
        bitrate = 128,
        quality,
        start = 0,
        end,
        filename,
        tags = {},
        timeout = 180_000,
        pollInterval = 3000,
    } = {}
) {
    return run(url, timeout, async (request, { info, fields }, signal) => {
        if (type !== 'audio' && type !== 'video') {
            throw new DirpyError('INVALID_OPTION', "type harus 'audio' atau 'video'.");
        }
        const duration = info.durationSeconds;
        const stop = end ?? duration;
        if (stop == null) throw new DirpyError('END_REQUIRED', 'Durasi tidak diketahui, isi opsi end (detik).');
        if (start < 0 || stop <= start || (duration != null && stop > duration)) {
            throw new DirpyError('INVALID_RANGE', 'Rentang waktu di luar durasi media.');
        }

        const free = (list, val, name) => {
            const found = list.find((o) => o.value === val);
            if (!found) throw new DirpyError('INVALID_OPTION', `${name} '${val}' tidak tersedia.`);
            if (found.premium) throw new DirpyError('PREMIUM_REQUIRED', `${name} '${val}' butuh Dirpy Premium.`);
        };

        const defaultQuality = (
            info.qualities.find((o) => o.value === info.highestFreeQuality && !o.premium) ??
            info.qualities.find((o) => !o.premium)
        )?.value;

        const name =
            String(filename || info.title || 'dirpy-download')
                .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_')
                .replace(/^[ .]+|[ .]+$/g, '')
                .slice(0, 64) || 'dirpy-download';

        const form = {
            ...fields,
            file_type: type,
            output_filename: name,
            request_id: '',
            start: String(start),
            end: String(stop),
        };

        if (defaultQuality) form.video_quality = defaultQuality;
        if (info.videoFormats.some((o) => o.value === 'mp4' && !o.premium)) form.video_format = 'mp4';
        if (info.audioFormats.some((o) => o.value === 'mp3' && !o.premium)) form.audio_codec = 'mp3';

        if (type === 'audio') {
            free(info.audioFormats, 'mp3', 'Format');
            free(info.bitrates, String(bitrate), 'Bitrate');
            form.audio_bitrate = String(bitrate);
        } else {
            free(info.videoFormats, 'mp4', 'Format');
            free(info.qualities, quality ?? defaultQuality, 'Kualitas');
            form.video_quality = quality ?? defaultQuality;
        }

        if ('subtitles' in form) form.subtitles = 'false';
        if ('title' in form) form.title = form.title.slice(0, 64);
        for (const [key, val] of Object.entries(tags)) {
            if (key in form) form[key] = String(val).slice(0, 64);
        }

        const csrf = fields.csrf_token;
        const begin = await request('/studio', { method: 'POST', form, csrf });
        const requestId = begin.json?.request_id;
        if (!requestId) throw new DirpyError('BAD_RESPONSE', 'Dirpy tidak mengembalikan ID proses.');

        while (true) {
            const { json } = await request('/download/status', {
                method: 'POST',
                form: { request_id: requestId, csrf_token: csrf },
                csrf,
            });
            const state = String(json?.file_status ?? '').toUpperCase();
            if (state === 'COMPLETE') break;
            if (!['PROCESSING', 'PENDING', 'QUEUED', 'WAITING', 'STARTED'].includes(state)) {
                throw new DirpyError('JOB_FAILED', json?.message || 'Konversi Dirpy gagal.');
            }
            await new Promise((resolve) => setTimeout(resolve, pollInterval));
            signal.throwIfAborted();
        }

        const file = await request('/download/file', {
            method: 'POST',
            form: { ...form, request_id: requestId },
            csrf,
            allowRedirect: true,
        });
        if (!file.location) throw new DirpyError('NO_DOWNLOAD_LINK', 'Dirpy tidak memberi tautan unduhan.');
        const link = new URL(file.location, BASE);
        if (link.protocol !== 'https:') throw new DirpyError('UNSAFE_URL', 'Tautan unduhan tidak aman.');

        const ext = type === 'audio' ? 'mp3' : 'mp4';
        return {
            url: link.href,
            title: info.title,
            quality: type === 'audio' ? `${bitrate} kbps (MP3)` : (quality ?? defaultQuality ?? 'MP4'),
            fileName: `${name}.${ext}`,
            mimetype: type === 'audio' ? 'audio/mpeg' : 'video/mp4',
            thumbnail: info.thumbnail,
            duration: info.duration,
        };
    });
}

async function getVideoInfo(url) {
    const result = await download(url, { type: 'video' });
    return {
        title: result.title,
        download_urls: [
            {
                name: result.quality,
                url: result.url,
            },
        ],
    };
}
