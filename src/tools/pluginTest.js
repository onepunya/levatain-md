import { existsSync, readFileSync } from 'fs';
import { mkdir, open, readFile, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { deflateSync } from 'zlib';
import { MSG } from '../wa/messages.js';
import { makeSendHelpers } from '../wa/reply.js';

export const INPUTS_PATH = './test/plugin-inputs.json';
export const URLS_PATH = './test/urls.conf';
export const REPORT_PATH = './logs/plugin-test-last.json';

const FIXTURE_DIR = './test/fixtures';
const GEN_DIR = join(tmpdir(), 'levatain-plugintest');
const TEST_ID = 'plugintest@s.whatsapp.net';
const TEST_NAME = 'Plugin Tester';
const BOT_ID = '6280000000000:1@s.whatsapp.net';

const DEFAULT_TIMEOUT_MS = 90_000;
const HEAVY_TIMEOUT_MS = 240_000;
const SLOW_MS = 30_000;
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_AGENT =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';

const MEDIA_KINDS = ['image', 'video', 'audio', 'sticker', 'document'];
const FIXTURE_TYPES = ['image', 'audio', 'video', 'sticker'];
const NON_OUTPUT = new Set(['react', 'delete', 'edit']);
const ERROR_START = /^\s*(?:❌|⚠|🚫)/u;

const FIXTURE_EXT = {
    image: ['jpg', 'jpeg', 'png', 'webp'],
    audio: ['mp3', 'ogg', 'opus', 'm4a', 'wav'],
    video: ['mp4', 'mov', 'mkv', 'webm'],
    sticker: ['webp']
};

const MIME_BY_EXT = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg; codecs=opus',
    opus: 'audio/ogg; codecs=opus',
    m4a: 'audio/mp4',
    wav: 'audio/wav',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    webm: 'video/webm'
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clean = (text, max = 160) =>
    String(text ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function fmtMs(ms) {
    if (ms == null) return '-';
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
    return `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
}

/* ───────────────────────── fixtures media ───────────────────────── */

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
}

const clamp = n => Math.max(0, Math.min(255, Math.round(n)));

export function makePng(size = 512) {
    const stride = size * 3 + 1;
    const raw = Buffer.alloc(stride * size);
    const c = size / 2;
    const radius = size * 0.28;

    for (let y = 0; y < size; y++) {
        raw[y * stride] = 0;
        for (let x = 0; x < size; x++) {
            const d = Math.hypot(x - c, y - c);
            let r;
            let g;
            let b;
            if (d < radius) {
                const shade = 1 - (d / radius) * 0.35;
                [r, g, b] = [220 * shade, 60 * shade, 70 * shade];
            } else if (d < radius + 6) {
                [r, g, b] = [30, 30, 30];
            } else {
                const t = y / size;
                [r, g, b] = [120 + 60 * t, 180 + 40 * t, 235 - 30 * t];
            }
            const o = y * stride + 1 + x * 3;
            raw[o] = clamp(r);
            raw[o + 1] = clamp(g);
            raw[o + 2] = clamp(b);
        }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

export function makeWav(seconds = 3, rate = 16000) {
    const samples = seconds * rate;
    const data = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) {
        const t = i / rate;
        const envelope = Math.min(1, t * 8, (seconds - t) * 8);
        const value = Math.sin(2 * Math.PI * 440 * t) * 0.5 + Math.sin(2 * Math.PI * 660 * t) * 0.25;
        data.writeInt16LE(Math.round(value * envelope * 0.6 * 32767), i * 2);
    }

    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

async function makeVideo() {
    const out = join(GEN_DIR, 'sample.mp4');
    if (existsSync(out)) return readFile(out);

    const { default: ffmpeg } = await import('fluent-ffmpeg');
    await mkdir(GEN_DIR, { recursive: true });
    await new Promise((resolve, reject) => {
        ffmpeg()
            .input('testsrc=duration=3:size=320x240:rate=15')
            .inputFormat('lavfi')
            .input('sine=frequency=440:duration=3')
            .inputFormat('lavfi')
            .outputOptions([
                '-c:v libx264',
                '-pix_fmt yuv420p',
                '-preset ultrafast',
                '-c:a aac',
                '-shortest',
                '-movflags +faststart'
            ])
            .on('end', resolve)
            .on('error', reject)
            .save(out);
    });
    return readFile(out);
}

async function makeStickerWebp() {
    const { default: sharp } = await import('sharp');
    return sharp(makePng(512)).resize(512, 512).webp().toBuffer();
}

function findUserFixture(type) {
    for (const ext of FIXTURE_EXT[type] || []) {
        const path = `${FIXTURE_DIR}/${type}.${ext}`;
        if (existsSync(path)) return { path, ext };
    }
    return null;
}

async function loadFixture(type) {
    const mine = findUserFixture(type);
    if (mine) return { type, buffer: await readFile(mine.path), mimetype: MIME_BY_EXT[mine.ext] };

    if (type === 'image') return { type, buffer: makePng(512), mimetype: 'image/png' };
    if (type === 'audio') return { type, buffer: makeWav(3), mimetype: 'audio/wav' };
    if (type === 'video') return { type, buffer: await makeVideo(), mimetype: 'video/mp4' };
    if (type === 'sticker') return { type, buffer: await makeStickerWebp(), mimetype: 'image/webp' };
    throw new Error(`fixture "${type}" tidak dikenal`);
}

function createFixtureCache() {
    const cache = new Map();
    return type => {
        if (!FIXTURE_TYPES.includes(type))
            return Promise.reject(new Error(`fixture "${type}" tidak dikenal (pakai: ${FIXTURE_TYPES.join(', ')})`));
        if (!cache.has(type)) {
            cache.set(
                type,
                loadFixture(type).catch(e => {
                    throw new Error(`fixture ${type} gagal dibuat: ${clean(e.message, 100)}`);
                })
            );
        }
        return cache.get(type);
    };
}

/* ───────────────────────── file input ───────────────────────── */

function normalizeSpec(key, value) {
    const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : { input: value };
    const [cmd, label = ''] = key.split('#');
    return {
        key,
        cmd: cmd.trim().toLowerCase(),
        label,
        input: obj.input == null ? '' : String(obj.input).trim(),
        needs: obj.needs || null,
        media: obj.media ? [].concat(obj.media) : [],
        viewOnce: !!obj.viewOnce,
        mention: !!obj.mention,
        expect: String(obj.expect || 'any').toLowerCase(),
        match: obj.match || null,
        heavy: !!obj.heavy,
        skip: obj.skip || null,
        timeout: Number(obj.timeout) || null,
        slow: Number(obj.slow) || null,
        allowEmpty: !!obj.allowEmpty
    };
}

function parseUrlsConf(path) {
    const map = new Map();
    if (!existsSync(path)) return map;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
        const text = line.trim();
        if (!text || text.startsWith('//') || text.startsWith(';')) continue;
        const eq = text.indexOf('=');
        if (eq < 1) continue;
        const key = text.slice(0, eq).trim().toLowerCase();
        const value = text
            .slice(eq + 1)
            .trim()
            .replace(/^["']|["']$/g, '');
        if (value) map.set(key, value);
    }
    return map;
}

export function loadInputs(path = INPUTS_PATH, urlsPath = URLS_PATH) {
    if (!existsSync(path)) return { specs: [], error: `file input tidak ketemu: ${path}` };

    let json;
    try {
        json = JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
        return { specs: [], error: `JSON rusak di ${path}: ${clean(e.message, 120)}` };
    }

    const specs = Object.entries(json)
        .filter(([key]) => !key.startsWith('_'))
        .map(([key, value]) => normalizeSpec(key, value));

    const urls = parseUrlsConf(urlsPath);
    for (const spec of specs) {
        if (spec.needs !== 'url') continue;
        const k = spec.key.toLowerCase();
        const fromConf = urls.get(k) || urls.get(k.replace('#', '_'));
        if (fromConf) spec.input = fromConf;
    }

    return { specs, error: null };
}

function blockedByInput(spec) {
    if (spec.needs === 'url') {
        if (!spec.input) return 'butuh URL';
        if (!/^https?:\/\/\S+$/i.test(spec.input.split(/\s+/)[0])) return 'URL tidak valid';
        return null;
    }
    if (spec.needs && !spec.input) return `butuh ${spec.needs}`;
    return null;
}

/* ───────────────────────── sock tangkap-output ───────────────────────── */

let progressRe = null;

function isProgressText(text) {
    if (!progressRe) {
        const parts = Object.entries(MSG)
            .filter(([key]) => key.startsWith('wait.'))
            .map(([, value]) => String(value))
            .filter(value => value.replace(/\{\w+\}/g, '').trim().length >= 3)
            .map(value =>
                value
                    .split(/\{\w+\}/)
                    .map(escapeRe)
                    .join('.*')
            );
        progressRe = parts.length ? new RegExp(`^(?:${parts.join('|')})$`, 's') : /$^/;
    }
    const t = String(text || '').trim();
    return progressRe.test(t) || /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u.test(t) || /[█░]{4,}/u.test(t);
}

function classify(content) {
    if (!content || typeof content !== 'object') return 'other';
    if (content.react) return 'react';
    if (content.delete) return 'delete';
    for (const kind of MEDIA_KINDS) if (content[kind] != null) return kind;
    if (typeof content.text === 'string') return content.edit ? 'edit' : 'text';
    return 'other';
}

function looksTextual(buf) {
    const head = buf.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
    if (
        head.startsWith('<!doctype') ||
        head.startsWith('<html') ||
        head.startsWith('<head') ||
        head.startsWith('<body')
    )
        return 'HTML';
    if (head.startsWith('<?xml') || head.startsWith('<svg')) return 'XML';
    if (head.startsWith('{') || head.startsWith('[')) return 'JSON';
    return null;
}

function describeError(e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'timeout';
    return e?.cause?.code || e?.cause?.message || e?.message || String(e);
}

function inspectBuffer(buf, kind, keep) {
    if (!buf.length) return { ok: false, source: 'buffer', bytes: 0, detail: 'buffer kosong' };
    const textual = looksTextual(buf);
    if (textual)
        return {
            ok: false,
            source: 'buffer',
            bytes: buf.length,
            detail: `isi ${kind} ternyata ${textual}, bukan media`
        };
    return { ok: true, source: 'buffer', bytes: buf.length, payload: keep ? buf : undefined };
}

async function inspectFile(path, kind, keep) {
    let info;
    try {
        info = await stat(path);
    } catch (e) {
        return {
            ok: false,
            source: 'file',
            detail: e.code === 'ENOENT' ? `file tidak ada: ${path}` : clean(e.message, 100)
        };
    }
    if (!info.isFile()) return { ok: false, source: 'file', detail: `bukan file: ${path}` };
    if (!info.size) return { ok: false, source: 'file', bytes: 0, detail: 'file kosong' };

    const handle = await open(path, 'r');
    try {
        const head = Buffer.alloc(256);
        const { bytesRead } = await handle.read(head, 0, 256, 0);
        const textual = looksTextual(head.subarray(0, bytesRead));
        if (textual)
            return {
                ok: false,
                source: 'file',
                bytes: info.size,
                detail: `isi ${kind} ternyata ${textual}, bukan media`
            };
    } finally {
        await handle.close();
    }

    return { ok: true, source: 'file', bytes: info.size, payload: keep ? await readFile(path) : undefined };
}

async function inspectRemote(url, kind, original, keep) {
    let host = url;
    try {
        host = new URL(url).host;
    } catch {}

    try {
        const res = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            headers: { 'user-agent': PROBE_AGENT, range: 'bytes=0-2047', accept: '*/*' },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
        });

        let head = Buffer.alloc(0);
        try {
            const reader = res.body?.getReader();
            if (reader) {
                const { value } = await reader.read();
                if (value) head = Buffer.from(value).subarray(0, 2048);
                await reader.cancel().catch(() => {});
            }
        } catch {}

        const type = (res.headers.get('content-type') || '').toLowerCase();
        const range = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
        const bytes = range ? Number(range[1]) : Number(res.headers.get('content-length')) || null;
        const base = { source: 'url', host, bytes, payload: keep ? original : undefined };

        if (!res.ok) return { ...base, ok: false, detail: `${host} → HTTP ${res.status}` };
        if (type.startsWith('text/') || type.includes('json'))
            return { ...base, ok: false, detail: `${host} → ${type.split(';')[0]}, bukan media` };
        const textual = looksTextual(head);
        if (textual) return { ...base, ok: false, detail: `${host} → isi ${textual}, bukan media` };
        return { ...base, ok: true };
    } catch (e) {
        const reason = describeError(e);
        if (reason === 'timeout')
            return {
                ok: true,
                source: 'url',
                host,
                unverified: true,
                detail: `${host} tidak sempat dicek (timeout)`,
                payload: keep ? original : undefined
            };
        return { ok: false, source: 'url', host, detail: `${host} → ${reason}` };
    }
}

async function inspectPayload(value, kind, keep) {
    try {
        if (value == null) return { ok: false, detail: 'payload kosong' };
        if (Buffer.isBuffer(value) || value instanceof Uint8Array) return inspectBuffer(Buffer.from(value), kind, keep);

        let target = value;
        if (typeof value === 'object') {
            if ('stream' in value && !('url' in value))
                return { ok: true, source: 'stream', unverified: true, detail: 'stream tidak diperiksa' };
            if (!('url' in value)) return { ok: false, detail: 'format payload tidak dikenal' };
            target = value.url;
            if (Buffer.isBuffer(target)) return inspectBuffer(target, kind, keep);
        }

        target = String(target?.href || target);
        if (/^https?:\/\//i.test(target)) return await inspectRemote(target, kind, value, keep);
        if (target.startsWith('data:')) return { ok: true, source: 'data-url', bytes: target.length };
        return await inspectFile(target, kind, keep);
    } catch (e) {
        return { ok: false, detail: `gagal memeriksa payload: ${clean(e.message, 100)}` };
    }
}

export function createCapture({ keep = false } = {}) {
    const outputs = [];
    const calls = [];
    const byKey = new Map();
    const state = { closed: false, seq: 0 };

    const nextKey = jid => ({ id: `PLUGINTEST${++state.seq}`, remoteJid: jid, fromMe: true });

    const sendMessage = async (jid, content = {}) => {
        const key = nextKey(jid);
        if (state.closed) return { key, message: {} };

        const kind = classify(content);
        const out = { kind, keyId: key.id };
        if (typeof content.text === 'string') out.text = content.text;
        if (typeof content.caption === 'string' && content.caption) out.caption = content.caption;
        if (content.mimetype) out.mimetype = content.mimetype;
        if (content.fileName) out.fileName = content.fileName;

        if (MEDIA_KINDS.includes(kind)) {
            const { payload, ...info } = await inspectPayload(content[kind], kind, keep);
            Object.assign(out, info);
            if (keep && payload !== undefined) out.forward = { ...content, [kind]: payload };
        }

        if (state.closed) return { key, message: {} };

        if (kind === 'edit' && content.edit?.id && byKey.has(content.edit.id)) {
            byKey.get(content.edit.id).progress = true;
        }
        byKey.set(key.id, out);
        outputs.push(out);
        return { key, message: { conversation: out.text || '' }, status: 1 };
    };

    const relayMessage = async (jid, message, options = {}) => {
        const id = options.messageId || `PLUGINTEST${++state.seq}`;
        if (!state.closed) outputs.push({ kind: 'other', via: 'relay', keyId: id });
        return id;
    };

    const base = {
        user: { id: BOT_ID, lid: '100000000000000:1@lid', name: 'Plugin Test Bot' },
        authState: { creds: { me: { id: BOT_ID, name: 'Plugin Test Bot' } } },
        ev: { on() {}, off() {}, emit() {}, removeAllListeners() {} },
        logger: {
            info() {},
            warn() {},
            error() {},
            debug() {},
            trace() {},
            child() {
                return this;
            }
        },
        sendMessage,
        relayMessage,
        sendPresenceUpdate: async () => {},
        presenceSubscribe: async () => {},
        readMessages: async () => {},
        updateMediaMessage: async m => m,
        waUploadToServer: async () => ({
            url: 'https://mmg.whatsapp.net/plugintest',
            mediaUrl: 'https://mmg.whatsapp.net/plugintest',
            directPath: '/plugintest',
            handle: 'plugintest'
        })
    };

    const sock = new Proxy(base, {
        get(target, prop, receiver) {
            if (prop in target) return Reflect.get(target, prop, receiver);
            if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
            return async () => {
                calls.push(String(prop));
                return undefined;
            };
        }
    });

    return {
        sock,
        outputs,
        calls,
        close: () => {
            state.closed = true;
        }
    };
}

/* ───────────────────────── pesan & context palsu ───────────────────────── */

function buildRaw(body, media, viewOnce) {
    const id = `PLUGINTEST${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const inner = {};

    if (!media.length) inner.conversation = body;
    for (const item of media) {
        const part = { mimetype: item.mimetype, fileLength: item.buffer.length, __testBuffer: item.buffer };
        if (item.type === 'audio') part.ptt = false;
        else if (item.type === 'sticker') part.isAnimated = false;
        else part.caption = body;
        inner[`${item.type}Message`] = part;
    }

    const message = viewOnce && media.length ? { viewOnceMessageV2: { message: inner } } : inner;
    return {
        key: { id, remoteJid: TEST_ID, fromMe: false },
        message,
        pushName: TEST_NAME,
        messageTimestamp: Math.floor(Date.now() / 1000)
    };
}

function buildContext(sock, spec, media) {
    const body = `.${spec.cmd}${spec.input ? ` ${spec.input}` : ''}`;
    const raw = buildRaw(body, media, spec.viewOnce);
    const user = {
        jid: TEST_ID,
        lid: '',
        name: TEST_NAME,
        hit: 0,
        banned: false,
        bannedReason: '',
        lastChat: Date.now(),
        warns: 0,
        registered: true,
        username: 'tester',
        age: 20,
        province: 'Test',
        plan: 'free',
        planExpiry: 0,
        limitUsed: 0,
        lastLimitReset: 0,
        lang: 'id'
    };
    const gdb = {
        users: { [TEST_ID]: user },
        groups: {},
        settings: { maintenance: false, mode: 'public', stickerCmds: {} }
    };
    const message = {
        from: TEST_ID,
        pushname: TEST_NAME,
        raw,
        body,
        quoted: null,
        sender: TEST_ID,
        isGroup: false,
        device: 'android',
        key: raw.key
    };

    return {
        body,
        raw,
        from: TEST_ID,
        db: user,
        gdb,
        isOwner: false,
        isAdmin: false,
        isBotAdmin: false,
        isGroup: false,
        isMentioned: false,
        participants: [],
        admins: [],
        groupMetadata: null,
        senderIds: [TEST_ID],
        primaryId: TEST_ID,
        botNumber: BOT_ID.split(':')[0],
        botNums: [BOT_ID.split(':')[0]],
        mentionedJid: spec.mention ? ['6281234567890@s.whatsapp.net'] : [],
        pushname: TEST_NAME,
        saveDb: async () => {},
        device: 'android',
        ...makeSendHelpers(sock, TEST_ID, raw),
        message,
        command: spec.cmd
    };
}

/* ───────────────────────── penilaian hasil ───────────────────────── */

function judge(spec, { outputs, error, timedOut, ms, timeoutMs }) {
    if (timedOut)
        return { status: 'fail', code: 'timeout', reason: `tidak selesai dalam ${Math.round(timeoutMs / 1000)} detik` };
    if (error) return { status: 'fail', code: 'error', reason: clean(error.message || error) };

    const isTextKind = o => o.kind === 'text' || o.kind === 'edit';
    const errors = outputs.filter(o => isTextKind(o) && o.text && ERROR_START.test(o.text));
    const finals = outputs.filter(
        o =>
            !NON_OUTPUT.has(o.kind) &&
            !errors.includes(o) &&
            !o.progress &&
            !(o.kind === 'text' && isProgressText(o.text))
    );

    if (errors.length && !finals.length) return { status: 'fail', code: 'plugin-error', reason: clean(errors[0].text) };

    const bad = finals.find(o => o.ok === false);
    if (bad) return { status: 'fail', code: 'bad-media', reason: `${bad.kind}: ${bad.detail}` };

    if (!finals.length) {
        if (spec.allowEmpty) return { status: 'pass', code: 'ok' };
        return { status: 'fail', code: 'empty', reason: 'plugin selesai tanpa mengirim hasil' };
    }

    if (spec.expect !== 'any') {
        const got = [...new Set(finals.map(o => o.kind))];
        if (!got.includes(spec.expect))
            return {
                status: 'fail',
                code: 'expect',
                reason: `harapannya ${spec.expect}, yang keluar: ${got.join(', ') || '-'}`
            };
    }

    if (spec.match) {
        let re;
        try {
            re = new RegExp(spec.match, 'i');
        } catch (e) {
            return { status: 'fail', code: 'config', reason: `regex "match" tidak valid: ${clean(e.message, 80)}` };
        }
        const haystack = finals.map(o => `${o.text || ''}\n${o.caption || ''}`).join('\n');
        if (!re.test(haystack))
            return { status: 'fail', code: 'match', reason: `hasil tidak cocok dengan /${spec.match}/` };
    }

    const warnings = [];
    if (errors.length) warnings.push(`ada pesan error tapi hasil tetap terkirim: ${clean(errors[0].text, 80)}`);
    if (finals.some(o => o.unverified)) warnings.push(finals.find(o => o.unverified).detail);
    if (ms > (spec.slow ? spec.slow * 1000 : SLOW_MS)) warnings.push(`lambat ${fmtMs(ms)}`);

    return warnings.length
        ? { status: 'warn', code: 'warn', reason: warnings.join('; ') }
        : { status: 'pass', code: 'ok' };
}

function summarize(outputs) {
    return outputs
        .filter(o => !NON_OUTPUT.has(o.kind) && !o.progress && !(o.kind === 'text' && isProgressText(o.text)))
        .map(o => ({
            kind: o.kind,
            ...(o.bytes != null ? { bytes: o.bytes } : {}),
            ...(o.source ? { source: o.source } : {}),
            ...(o.host ? { host: o.host } : {}),
            ...(o.ok === false ? { problem: o.detail } : {}),
            ...(o.text ? { text: clean(o.text, 120) } : {})
        }));
}

/* ───────────────────────── eksekusi ───────────────────────── */

async function attemptOnce(spec, plugin, media, env) {
    const timeoutMs = spec.timeout ? spec.timeout * 1000 : spec.heavy ? HEAVY_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
    const capture = createCapture({ keep: env.keep });
    const ctx = buildContext(capture.sock, spec, media);

    const started = Date.now();
    let timedOut = false;
    let error = null;
    let timer;

    try {
        await Promise.race([
            Promise.resolve().then(() => plugin.run(capture.sock, ctx)),
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    reject(new Error('timeout'));
                }, timeoutMs);
            })
        ]);
    } catch (e) {
        if (!timedOut) error = e;
    } finally {
        clearTimeout(timer);
        capture.close();
    }

    const ms = Date.now() - started;
    const verdict = judge(spec, { outputs: capture.outputs, error, timedOut, ms, timeoutMs });
    const forward = env.keep ? capture.outputs.filter(o => o.forward && !o.progress).map(o => o.forward) : [];

    return { ...verdict, ms, outputs: summarize(capture.outputs), forward };
}

async function runOne(spec, plugin, env) {
    const base = {
        key: spec.key,
        cmd: spec.cmd,
        tag: plugin.meta?.interface?.tag || '-',
        heavy: spec.heavy,
        input: spec.input
    };

    if (spec.skip) return { ...base, status: 'skip', code: 'skip', reason: String(spec.skip) };

    const blocked = blockedByInput(spec);
    if (blocked) return { ...base, status: 'skip', code: 'needs', reason: blocked };
    if (env.light && spec.heavy) return { ...base, status: 'skip', code: 'light', reason: 'berat (mode light)' };

    let media;
    try {
        media = await Promise.all(spec.media.map(type => env.fixture(type)));
    } catch (e) {
        return { ...base, status: 'skip', code: 'fixture', reason: clean(e.message, 120) };
    }

    const maxAttempts = 1 + (spec.heavy ? 0 : Math.max(0, env.retries));
    let last;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        last = await attemptOnce(spec, plugin, media, env);
        last.attempts = attempt;
        if (last.status === 'pass' || last.status === 'warn' || last.code === 'empty' || last.code === 'config') break;
    }

    return { ...base, ...last };
}

async function loadDeps(pluginMap) {
    if (pluginMap) return { plugins: pluginMap, clearHistory: null };

    const loader = await import('../core/loader.js');
    if (!loader.plugins.size) await loader.loadPlugins();

    let clearHistory = null;
    try {
        ({ clearHistory } = await import('../ai/memory.js'));
    } catch {}

    return { plugins: loader.plugins, clearHistory };
}

export async function runPluginTests(options = {}) {
    const {
        only = [],
        light = false,
        retries = 1,
        delayMs = 1200,
        keep = false,
        inputsPath = INPUTS_PATH,
        onProgress = null,
        plugins: pluginMap = null,
        cleanup = null
    } = options;

    const started = Date.now();
    const { plugins, clearHistory } = await loadDeps(pluginMap);
    const { specs, error } = loadInputs(inputsPath);

    const tokens = only.map(t => String(t).toLowerCase()).filter(t => t && t !== 'all');
    const known = new Set(specs.map(spec => spec.cmd));
    const selected = [];
    const unknown = [];

    for (const spec of specs) {
        const plugin = plugins.get(spec.cmd);
        if (!plugin) {
            unknown.push(spec.key);
            continue;
        }
        const tag = String(plugin.meta?.interface?.tag || '').toLowerCase();
        if (!tokens.length || tokens.some(t => t === spec.cmd || t === spec.key.toLowerCase() || t === tag)) {
            selected.push({ spec, plugin });
        }
    }

    const uncovered = [];
    if (!tokens.length) {
        const seen = new Set();
        for (const plugin of plugins.values()) {
            if (seen.has(plugin.meta)) continue;
            seen.add(plugin.meta);
            const cmds = [plugin.meta?.interface?.cmd]
                .flat()
                .filter(Boolean)
                .map(c => String(c).toLowerCase());
            if (cmds.length && !cmds.some(c => known.has(c))) uncovered.push(cmds[0]);
        }
    }

    const env = { light, retries, keep, fixture: createFixtureCache() };
    const results = [];

    for (let i = 0; i < selected.length; i++) {
        const { spec, plugin } = selected[i];
        if (onProgress) {
            try {
                await onProgress({ index: i, total: selected.length, spec, results });
            } catch {}
        }

        const entry = await runOne(spec, plugin, env);
        results.push(entry);

        if (entry.status !== 'skip' && delayMs && i < selected.length - 1) await sleep(delayMs);
    }

    try {
        if (cleanup) await cleanup(TEST_ID);
        else if (clearHistory) await clearHistory(TEST_ID);
    } catch {}

    return {
        results,
        unknown: tokens.length ? [] : unknown,
        uncovered,
        error,
        filter: tokens,
        totalMs: Date.now() - started,
        finishedAt: new Date().toISOString()
    };
}

/* ───────────────────────── laporan ───────────────────────── */

export function formatReport(report, { full = false, bold = text => `*${text}*` } = {}) {
    const { results, unknown, uncovered, error } = report;
    const by = status => results.filter(r => r.status === status);
    const pass = by('pass');
    const warn = by('warn');
    const fail = by('fail');
    const skip = by('skip');
    const needs = skip.filter(r => r.code === 'needs');
    const otherSkips = skip.filter(r => r.code !== 'needs');
    const ran = pass.length + warn.length + fail.length;

    const line = r => `• ${r.key} — ${r.reason} (${fmtMs(r.ms)}${r.attempts > 1 ? `, ${r.attempts}x coba` : ''})`;
    const out = [`🧪 ${bold('Plugin Test')}`];

    if (error) out.push(`❌ ${error}`);
    out.push(
        `${ran} dites · ✅ ${pass.length} · ⚠️ ${warn.length} · ❌ ${fail.length} · ⏭ ${skip.length} · ${fmtMs(report.totalMs)}`
    );

    if (fail.length) out.push('', `❌ ${bold('Gagal')}`, ...fail.map(line));
    if (warn.length) out.push('', `⚠️ ${bold('Perlu dicek')}`, ...warn.map(line));

    if (needs.length) {
        out.push('', `📝 ${bold('Butuh input')} (isi URL di test/urls.conf)`);
        out.push(needs.map(r => (r.reason === 'butuh URL' ? r.key : `${r.key} [${r.reason}]`)).join(', '));
    }

    if (otherSkips.length) {
        const groups = new Map();
        for (const r of otherSkips) {
            if (!groups.has(r.reason)) groups.set(r.reason, []);
            groups.get(r.reason).push(r.key);
        }
        out.push('', `⏭ ${bold('Dilewati')}`);
        for (const [reason, keys] of groups) out.push(`• ${reason}: ${keys.join(', ')}`);
    }

    if (uncovered.length) out.push('', `❓ ${bold('Belum punya input')}: ${uncovered.join(', ')}`);
    if (unknown.length) out.push('', `❓ ${bold('Ada di JSON tapi command-nya tidak ada')}: ${unknown.join(', ')}`);

    if (full && pass.length) {
        out.push('', `✅ ${bold('Lolos')}`);
        for (const r of pass) {
            const kinds = [...new Set(r.outputs.map(o => o.kind))].join('+') || '-';
            out.push(`• ${r.key} (${kinds}, ${fmtMs(r.ms)})`);
        }
    }

    return out.join('\n');
}

export async function saveReport(report, path = REPORT_PATH) {
    const slim = { ...report, results: report.results.map(({ forward, ...rest }) => rest) };
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(slim, null, 2));
    return path;
}
