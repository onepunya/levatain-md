import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import ffmpeg from 'fluent-ffmpeg';
import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { logger } from './logger.js';
import { MAX_MEDIA_BYTES, MediaTooLargeError, assertBufferUnderLimit, sendRemoteMedia } from '../media/mediaLimit.js';

export const uniqueId = (prefixArg = 'id') => `${prefixArg}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function runFfmpegTempFile(buffer, { inExt = 'in', outExt = 'out', idPrefix = 'ff', configure } = {}) {
    return new Promise((resolve, reject) => {
        const tempDir = os.tmpdir();
        const id = uniqueId(idPrefix);
        const inputFile = path.join(tempDir, `${id}.${inExt}`);
        const outputFile = path.join(tempDir, `${id}.${outExt}`);

        const cleanup = () => {
            try { if (fs.existsSync(inputFile)) fs.unlinkSync(inputFile); } catch {}
            try { if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile); } catch {}
        };

        fs.writeFileSync(inputFile, buffer);

        const command = ffmpeg(inputFile);
        configure(command);
        command
            .on('end', () => {
                try {
                    const out = fs.readFileSync(outputFile);
                    cleanup();
                    resolve(out);
                } catch (error) {
                    cleanup();
                    reject(error);
                }
            })
            .on('error', error => {
                cleanup();
                reject(error);
            })
            .save(outputFile);
    });
}

export const toVoiceNoteOpus = buffer => runFfmpegTempFile(buffer, {
    inExt: 'mp3',
    outExt: 'ogg',
    idPrefix: 'vn',
    configure: command => command
        .audioCodec('libopus')
        .audioBitrate(64)
        .audioChannels(1)
        .format('ogg'),
});

export function applyAudioFilter(buffer, filterChain) {
    return new Promise((resolve, reject) => {
        const input = new PassThrough();
        input.end(buffer);

        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));
        output.on('end', () => resolve(Buffer.concat(chunks)));
        output.on('error', reject);

        ffmpeg(input)
            .audioFilters(filterChain)
            .audioCodec('libmp3lame')
            .audioBitrate(128)
            .format('mp3')
            .on('error', reject)
            .pipe(output, { end: true });
    });
}

export const typing = (sock, from) => sock.sendPresenceUpdate('composing', from);
export const getArgs = (body, slice = 1) => body.split(' ').slice(slice).join(' ').trim();

const VIDEO_EXT = /\.(mp4|mov|mkv|webm|3gp|m4v)(\?|$)/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp)(\?|$)/i;
const AUDIO_EXT = /\.(mp3|ogg|wav|m4a|opus|aac)(\?|$)/i;

export function guessMediaType(url = '', hint = '') {
    const h = String(hint).toLowerCase();
    if (h.includes('video')) return 'video';
    if (h.includes('image') || h.includes('photo') || h.includes('picture')) return 'image';
    if (h.includes('audio')) return 'audio';
    if (VIDEO_EXT.test(url)) return 'video';
    if (IMAGE_EXT.test(url)) return 'image';
    if (AUDIO_EXT.test(url)) return 'audio';
    return 'document';
}

async function detectRealMediaType(url) {
    const fromHeader = (ct) => {
        if (!ct) return null;
        if (ct.startsWith('image/')) return 'image';
        if (ct.startsWith('video/')) return 'video';
        if (ct.startsWith('audio/')) return 'audio';
        return null;
    };
    try {
        const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
        const type = fromHeader(res.headers.get('content-type'));
        if (type) return type;
    } catch {}
    try {

        const res = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-64' }, redirect: 'follow' });
        return fromHeader(res.headers.get('content-type'));
    } catch {}
    return null;
}

export async function sendAnyMedia(sock, jid, item, options = {}) {
    const { caption = '', quoted } = options;
    const url = typeof item === 'string' ? item : (item.url || item.media);
    if (!url) throw new Error('sendAnyMedia: URL media kosong.');

    const hint = typeof item === 'string' ? '' : item.type;
    const type = (await detectRealMediaType(url)) || guessMediaType(url, hint);
    return sendRemoteMedia(sock, jid, { url, type, caption, quoted });
}

export async function sendMediaBatch(sock, jid, items, options = {}) {
    const list = Array.isArray(items) ? items : [items];
    const results = [];
    for (let i = 0; i < list.length; i++) {
        results.push(await sendAnyMedia(sock, jid, list[i], { ...options, caption: i === 0 ? (options.caption || '') : '' }));
    }
    return results;
}

export function getMediaMessage(raw, quoted, types = ['image', 'video', 'audio', 'sticker']) {
    const msg = raw?.message;
    const qMsg = msg?.extendedTextMessage?.contextInfo?.quotedMessage || quoted?.raw?.message;
    for (const type of types) {
        const key = `${type}Message`;
        const found = msg?.[key]
            || msg?.viewOnceMessage?.message?.[key]
            || msg?.viewOnceMessageV2?.message?.[key]
            || qMsg?.[key]
            || qMsg?.viewOnceMessage?.message?.[key]
            || qMsg?.viewOnceMessageV2?.message?.[key];
        if (found) return { media: found, type };
    }
    return null;
}

export async function downloadMedia(raw, quoted, types = ['image', 'video', 'audio', 'sticker']) {
    const result = getMediaMessage(raw, quoted, types);
    if (!result) return null;

    if (result.media.__testBuffer) {
        const buffer = result.media.__testBuffer;
        return { buffer, type: result.type, mimetype: result.media.mimetype || null, size: buffer.length };
    }

    const declared = Number(result.media.fileLength || 0);
    if (declared > MAX_MEDIA_BYTES) {
        throw new MediaTooLargeError(declared, 'upload');
    }

    const stream = await downloadContentFromMessage(result.media, result.type);
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_MEDIA_BYTES) throw new MediaTooLargeError(size, 'upload');
        chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);
    assertBufferUnderLimit(buffer, 'upload');
    return { buffer, type: result.type, mimetype: result.media.mimetype || null, size };
}

export const getExtFromMime = (mime) => {
    const clean = String(mime || '').toLowerCase().trim();
    const [typePart = '', subtypePart = ''] = clean.split('/');
    const subtype = subtypePart.split(';')[0].trim();
    const map = {
        jpeg: 'jpg', jpg: 'jpg', png: 'png', gif: 'gif', webp: 'webp',
        mp4: 'mp4', webm: 'webm', quicktime: 'mov', 'x-matroska': 'mkv', '3gpp': '3gp',
        mpeg: 'mp3', mp3: 'mp3', ogg: 'ogg', opus: 'ogg', wav: 'wav', 'x-wav': 'wav',
        'mp4a-latm': 'm4a', m4a: 'm4a', aac: 'aac', flac: 'flac',
        pdf: 'pdf', zip: 'zip'
    };
    if (map[subtype]) return map[subtype];
    if (subtype) return subtype.replace(/^x-/, '');
    if (typePart === 'audio') return 'mp3';
    if (typePart === 'video') return 'mp4';
    if (typePart === 'image') return 'jpg';
    return 'bin';
};
const _getExt = getExtFromMime;

const _withTimeout = (promise, ms) =>
    Promise.race([promise, new Promise((_, r) => setTimeout(() => r(new Error(`timeout ${ms}ms`)), ms))]);

const _catbox = async (buffer, mime) => {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([buffer], { type: mime }), `upload.${_getExt(mime)}`);
    const res = await _withTimeout(fetch('https://catbox.moe/user.php', { method: 'POST', body: form }), 20000);
    const txt = await res.text();
    if (!txt.startsWith('https://')) throw new Error(txt.slice(0, 80));
    return txt.trim();
};

const _litterbox = async (buffer, mime) => {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('time', '72h');
    form.append('fileToUpload', new Blob([buffer], { type: mime }), `upload.${_getExt(mime)}`);
    const res = await _withTimeout(fetch('https://litterbox.catbox.moe/resources/internals/api.php', { method: 'POST', body: form }), 20000);
    const txt = await res.text();
    if (!txt.startsWith('https://')) throw new Error(txt.slice(0, 80));
    return txt.trim();
};

const _tmpfiles = async (buffer, mime) => {
    const ext = _getExt(mime);
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), `${Date.now()}.${ext}`);
    const res = await _withTimeout(fetch('https://tmpfiles.org/api/v1/upload', { method: 'POST', body: form }), 20000);
    const json = await res.json();
    if (!json?.data?.url) throw new Error('tmpfiles: no url');
    return json.data.url.replace('tmpfiles.org/', 'tmpfiles.org/dl/');
};

const _lunara = async (buffer, mime) => {
    const ext = _getExt(mime);
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), `upload.${ext}`);
    const res = await _withTimeout(fetch('https://lunara.softbotz.my.id/upload', {
        method: 'POST',
        body: form,
    }), 20000);
    const rawText = await res.text();
    let url = '';
    try {
        const parsed = JSON.parse(rawText);
        url = parsed?.file_url || parsed?.url || parsed?.data?.url || parsed?.link || parsed?.fileUrl || '';
    } catch {
        url = rawText.trim();
    }
    if (!/^https?:\/\//i.test(url)) throw new Error(rawText.slice(0, 80) || 'lunara: invalid url');
    return url.trim();
};

const _0x0st = async (buffer, mime) => {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), `upload.${_getExt(mime)}`);
    const res = await _withTimeout(fetch('https://0x0.st', {
        method: 'POST',
        body: form,
        headers: { 'User-Agent': 'curl/8.0' }
    }), 20000);
    const txt = (await res.text()).trim();
    if (!txt.startsWith('https://') && !txt.startsWith('http://')) throw new Error(txt.slice(0, 80));
    return txt;
};

export const uploadToUrl = async (buffer, mimetype = 'application/octet-stream') => {
    const safeMime = (typeof mimetype === 'string' && mimetype.trim()) ? mimetype.trim() : 'application/octet-stream';
    const services = [
        { name: 'lunara', fn: () => _lunara(buffer, safeMime) },
        { name: 'catbox', fn: () => _catbox(buffer, safeMime) },
        { name: '0x0.st', fn: () => _0x0st(buffer, safeMime) },
        { name: 'litterbox', fn: () => _litterbox(buffer, safeMime) },
        { name: 'tmpfiles', fn: () => _tmpfiles(buffer, safeMime) },
    ];
    const errors = [];
    for (const svc of services) {
        try {
            const url = await svc.fn();
            if (svc.name !== 'catbox') logger.warn(`[upload] fallback → ${svc.name}`);
            return url;
        } catch (e) {
            logger.warn(`[upload] ${svc.name} failed: ${e.message}`);
            errors.push(`${svc.name}: ${e.message}`);
        }
    }
    throw new Error(`All upload services failed: ${errors.join(' | ')}`);
};

export function cleanTempFiles(maxAgeMs = 10 * 60 * 1000) {
    try {
        const dir = os.tmpdir();
        const now = Date.now();
        for (const file of fs.readdirSync(dir)) {
            if (!/^(vn|fx)-\d+-/.test(file)) continue;
            const full = path.join(dir, file);
            try {
                const stat = fs.statSync(full);
                if (now - stat.mtimeMs > maxAgeMs) fs.unlinkSync(full);
            } catch {}
        }
    } catch (e) {
        logger.warn(`[cleanTempFiles] ${e.message}`);
    }
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

export const pick = arr => arr[Math.floor(Math.random() * arr.length)];

export function shuffle(arr) {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

export function truncate(text = '', max = 3500) {
    if (!text) return '';
    return text.length > max
        ? text.slice(0, max) + `\n… (dipotong, ${text.length - max} karakter lagi)`
        : text;
}

export function msToTime(ms) {
    const totalSec = Math.floor(ms / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    return { days, hours, minutes, seconds };
}

export function formatUptime(sec) {
    const { days, hours, minutes, seconds } = msToTime(sec * 1000);
    return [days && `${days}h`, hours && `${hours}j`, minutes && `${minutes}m`, `${seconds}d`].filter(Boolean).join(' ');
}

export function formatUptimeFull(ms) {
    const { days, hours, minutes, seconds } = msToTime(ms);
    return (days > 0 ? days + 'h ' : '') + hours + 'j ' + minutes + 'm ' + seconds + 'd';
}

export function formatDurationWords(ms) {
    const { days, hours, minutes, seconds } = msToTime(ms);
    if (days > 0) return `${days} hari`;
    if (hours > 0) return `${hours} jam`;
    if (minutes > 0) return `${minutes} menit`;
    return `${seconds} detik`;
}

export function base64ToBuffer(b64 = '') {
    return Buffer.from(String(b64).replace(/^data:.*;base64,/, ''), 'base64');
}

export function base64ToString(b64 = '') {
    return Buffer.from(String(b64), 'base64').toString('utf-8');
}

export async function fetchJson(url, options = {}) {
    const { headers = {}, timeout = 30000, method = 'GET', body } = options;
    const res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error(`fetchJson: HTTP ${res.status} ${url}`);
    return res.json();
}

export async function fetchBuffer(url, options = {}) {
    const { headers = {}, timeout = 30000 } = options;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`fetchBuffer: HTTP ${res.status} ${url}`);
    return Buffer.from(await res.arrayBuffer());
}
