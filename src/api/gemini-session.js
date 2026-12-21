import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { fileURLToPath } from 'url';

const BASE = 'https://gemini.google.com';
const STREAM_PATH = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';
const USER_AGENT =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';

const FALLBACK_BL = 'boq_gemini-web-uiserver_20261113.11_p0';
const FALLBACK_SID = '-4966488158871472830';

const TTL_MS = 6 * 60 * 60 * 1000;
const HANDSHAKE_TIMEOUT_MS = 8_000;
const HANDSHAKE_FAIL_TTL_MS = 2 * 60_000;
let handshakeFailedAt = 0;
let handshakeFailMsg = '';

const describeError = e => {
    const c = e?.cause;
    const code = e?.code || c?.code || c?.name;
    const detail = c?.message && c.message !== e?.message ? `: ${c.message}` : '';
    return `${e?.message || e}${code ? ` [${code}${detail}]` : ''}`;
};

const HEADER_LIMIT = 131072;
const MAX_REDIRECTS = 5;
const IP_FAMILY = process.env.GEMINI_IP_FAMILY === undefined ? 4 : Number(process.env.GEMINI_IP_FAMILY) || 0;
const isGoogleHost = h => /(^|\.)google\.com$/i.test(h);
const decodeBody = (res, buf) => {
    const enc = String(res.headers['content-encoding'] || '').toLowerCase();
    if (enc === 'gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
    return buf;
};

export const httpRequest = (url, { method = 'GET', headers = {}, body, timeoutMs = 30_000, deadline } = {}, hops = 0) =>
    new Promise((resolve, reject) => {
        const target = new URL(url);
        const limit = deadline || Date.now() + timeoutMs;
        const remaining = Math.max(1, limit - Date.now());
        const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        const payload = body == null ? null : Buffer.from(body);
        const reqHeaders = { 'accept-encoding': 'gzip, deflate, br', ...lower };
        if (payload) reqHeaders['content-length'] = payload.length;

        const isHttp = target.protocol === 'http:';
        const signal = AbortSignal.timeout(remaining);
        const fail = e => {
            if (signal.aborted) {
                const t = new Error(`Request timeout setelah ${timeoutMs}ms`);
                t.name = 'TimeoutError';
                return reject(t);
            }
            reject(e);
        };

        const req = (isHttp ? http : https).request(
            {
                hostname: target.hostname,
                port: target.port || (isHttp ? 80 : 443),
                path: target.pathname + target.search,
                method,
                headers: reqHeaders,
                maxHeaderSize: HEADER_LIMIT,
                signal,
                ...(IP_FAMILY ? { family: IP_FAMILY } : {})
            },
            res => {
                const status = res.statusCode;
                if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                    res.resume();
                    if (hops >= MAX_REDIRECTS) return reject(new Error('Terlalu banyak redirect'));
                    const next = new URL(res.headers.location, target);
                    const nextHeaders = { ...lower };
                    if (!isGoogleHost(next.hostname)) delete nextHeaders.cookie;
                    const toGet = status === 303 || ((status === 301 || status === 302) && method === 'POST');
                    if (toGet) delete nextHeaders['content-type'];
                    return resolve(
                        httpRequest(
                            next,
                            {
                                method: toGet ? 'GET' : method,
                                headers: nextHeaders,
                                body: toGet ? undefined : body,
                                timeoutMs,
                                deadline: limit
                            },
                            hops + 1
                        )
                    );
                }
                const chunks = [];
                res.on('data', c => chunks.push(c));
                res.on('error', fail);
                res.on('end', () => {
                    let text;
                    try {
                        text = decodeBody(res, Buffer.concat(chunks)).toString('utf8');
                    } catch (e) {
                        return reject(e);
                    }
                    resolve({
                        status,
                        ok: status >= 200 && status < 300,
                        headers: res.headers,
                        text: async () => text
                    });
                });
            }
        );
        req.on('error', fail);
        if (payload) req.write(payload);
        req.end();
    });
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.resolve(__dirname, '..', '..', '.levatain');
const CACHE_FILE = path.join(CACHE_DIR, 'gemini-session.json');

let mem = null;
let pending = null;
let reqCounter = Math.floor(Math.random() * 900000) + 100000;

const cookieKey = cookie => crypto.createHash('sha256').update(cookie).digest('hex').slice(0, 16);

const isFresh = (s, key) => s && s.key === key && s.snlm0e && Date.now() - s.fetchedAt < TTL_MS;

const readCache = key => {
    try {
        const d = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
        if (isFresh(d, key)) return d;
    } catch {}
    return null;
};

const writeCache = data => {
    try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(CACHE_FILE, JSON.stringify(data), { mode: 0o600 });
    } catch {}
};

let warnedCookie = false;
const handshake = async (cookie, key) => {
    if (!warnedCookie && !cookie.includes('__Secure-1PSID')) {
        warnedCookie = true;
        console.warn('[gemini-session] GEMINI_COOKIE tidak memuat __Secure-1PSID, kemungkinan cookie tidak lengkap');
    }
    const res = await httpRequest(`${BASE}/app`, {
        headers: {
            cookie,
            'user-agent': USER_AGENT,
            accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
        },
        timeoutMs: HANDSHAKE_TIMEOUT_MS
    });
    if (!res.ok) throw new Error(`Handshake HTTP ${res.status}`);
    const html = await res.text();
    const pick = re => html.match(re)?.[1] || '';

    const snlm0e = pick(/"SNlM0e":"([^"]+)"/);
    if (!snlm0e) {
        const err = new Error('Token SNlM0e tidak ditemukan (cookie kedaluwarsa / belum login)');
        err.auth = true;
        throw err;
    }

    return {
        key,
        snlm0e,
        buildLabel: pick(/"cfb2h":"([^"]+)"/) || pick(/"bl":"([^"]+)"/) || FALLBACK_BL,
        sid: pick(/"FdrFJe":"([^"]+)"/) || FALLBACK_SID,
        fetchedAt: Date.now()
    };
};

export const invalidateSession = () => {
    mem = null;
    try {
        fs.unlinkSync(CACHE_FILE);
    } catch {}
};

export const getSession = async (cookie, force = false) => {
    const key = cookieKey(cookie);
    if (!force) {
        if (isFresh(mem, key)) return mem;
        const cached = readCache(key);
        if (cached) return (mem = cached);
    }
    if (!force && Date.now() - handshakeFailedAt < HANDSHAKE_FAIL_TTL_MS) {
        const err = new Error(`handshake dilewati, baru gagal: ${handshakeFailMsg}`);
        err.skipped = true;
        throw err;
    }
    if (!pending) {
        pending = handshake(cookie, key)
            .then(s => {
                mem = s;
                writeCache(s);
                handshakeFailedAt = 0;
                return s;
            })
            .catch(e => {
                handshakeFailedAt = Date.now();
                handshakeFailMsg = describeError(e);
                throw e;
            })
            .finally(() => {
                pending = null;
            });
    }
    return pending;
};

const cleanText = text =>
    String(text || '')
        .replace(/\n*https?:\/\/googleusercontent\.com\/\w+_content\/[^\s]+/g, '')
        .trim();

export const parseStream = rawText => {
    let best = '';
    for (const line of String(rawText || '').split('\n')) {
        const t = line.trim();
        if (!t.startsWith('[') || !t.includes('"wrb.fr"')) continue;
        try {
            const outer = JSON.parse(t);
            if (!Array.isArray(outer)) continue;
            for (const item of outer) {
                if (!Array.isArray(item) || item[0] !== 'wrb.fr' || typeof item[2] !== 'string') continue;
                const inner = JSON.parse(item[2]);
                const cands = Array.isArray(inner?.[4]) ? inner[4] : [];
                for (const cand of cands) {
                    const txt = cand?.[1]?.[0];

                    if (typeof txt === 'string' && txt.length > best.length) best = txt;
                }
            }
        } catch {}
    }
    return cleanText(best);
};

const httpError = (message, { status, retryable = false } = {}) => {
    const err = new Error(message);
    err.status = status;
    err.retryable = retryable;
    return err;
};

const requestOnce = async (cookie, session, promptText, files) => {
    const url = new URL(BASE + STREAM_PATH);
    url.searchParams.set('bl', session?.buildLabel || FALLBACK_BL);
    url.searchParams.set('f.sid', session?.sid || FALLBACK_SID);
    url.searchParams.set('hl', 'id');
    url.searchParams.set('_reqid', String((reqCounter += 100000)));
    url.searchParams.set('rt', 'c');

    const inner = [
        [promptText, 0, null, files?.length ? files : null, null, null, 0],
        ['id'],
        ['', '', '', null, null, null, null, null, null, '']
    ];
    const body = new URLSearchParams();
    body.append('f.req', JSON.stringify([null, JSON.stringify(inner)]));
    if (session?.snlm0e) body.append('at', session.snlm0e);

    const res = await httpRequest(url, {
        method: 'POST',
        headers: {
            authority: 'gemini.google.com',
            accept: '*/*',
            'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
            'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
            origin: BASE,
            referer: `${BASE}/`,
            'user-agent': USER_AGENT,
            'x-same-domain': '1',
            cookie
        },
        body: body.toString(),
        timeoutMs: Math.max(30_000, Number(process.env.LLM_TIMEOUT_MS) || 180_000)
    });

    if (res.status === 429 || res.status === 402) throw httpError('Rate limit tercapai.', { status: res.status });
    if (!res.ok) {
        throw httpError(`HTTP Error ${res.status}`, {
            status: res.status,
            retryable: [400, 401, 403].includes(res.status)
        });
    }

    const text = parseStream(await res.text());
    if (!text) throw httpError('Failed to retrieve reply text', { retryable: true });
    return text;
};
export const geminiGenerate = async ({ cookie, promptText, files = [] }) => {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
        let session = null;
        try {
            session = await getSession(cookie, attempt > 0);
        } catch (e) {
            if (!e.skipped) console.warn(`[gemini-session] handshake gagal (${describeError(e)}), pakai mode lama`);
        }
        try {
            return await requestOnce(cookie, session, promptText, files);
        } catch (e) {
            lastErr = e;
            if (attempt === 0 && e.retryable) {
                invalidateSession();
                continue;
            }
            throw e;
        }
    }
    throw lastErr;
};
