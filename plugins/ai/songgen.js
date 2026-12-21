import crypto from 'node:crypto';
import { getArgs } from '../../src/util/index.js';
import { msg, ProgressMessage } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';

const BASE_URL = 'https://www.aisongmaker.io';
const SUPABASE_URL = 'https://yeppcqwsdijdkjlsesnl.supabase.co';
const DEFAULT_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InllcHBjcXdzZGlqZGtqbHNlc25sIiwicm9sZSI6ImFub24iLCJpYXQiOjE3MzQ2MjQwOTUsImV4cCI6MjA1MDIwMDA5NX0.A6BT-UIcCeKCCA4v-tdg4hFFOe_Qri4PvsM9aaw3h0k';
const COOKIE_NAME = 'sb-yeppcqwsdijdkjlsesnl-auth-token';

const TEMPMAIL_API = 'https://email.gue.lol';
const TEMPMAIL_DOMAINS = ['dracinku.app', 'dracinku.my.id', 'nbteam.dev', 'pastego.my.id'];

const BROWSER_HEADERS = {
    'accept-language': 'en-US,en;q=0.9',
    'sec-ch-ua': '"Chromium";v="137", "Not/A)Brand";v="24"',
    'sec-ch-ua-mobile': '?1',
    'sec-ch-ua-platform': '"Android"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin'
};

const RANDOM_STYLES = [
    'Pop',
    'Pop Rock',
    'Acoustic Pop',
    'Lo-Fi',
    'R&B',
    'Jazz',
    'EDM',
    'Hip-Hop',
    'Indie Folk',
    'Ballad',
    'Synthwave',
    'Alternative Rock'
];

const INTRO_TEXT = `🎵 *AI SONG MAKER — GUIDE*
━━━━━━━━━━━━━━━━━━━━
Generate a full song automatically from lyrics or as an instrumental!

*How to use:*
Copy the format below, fill it in, and send:

\`.buatlagu
title: Sunset in the City
style: Pop Acoustic
instrumental: false
exclude:
voice:
lyrics:
At the end of the day I wait for you
Soft wind whispers across the quiet night\`

*Fields:*
• *title:* Song title _(empty = random)_
• *style:* Music genre/style _(empty = random)_
• *instrumental:* \`true\` / \`false\` _(auto \`true\` if lyrics are empty)_
• *exclude:* Styles to exclude _(optional)_
• *voice:* AI voice ID/name _(optional)_
• *lyrics:* Song lyrics, supports multiple lines _(empty = instrumental)_
━━━━━━━━━━━━━━━━━━━━`;

class AisongMakerError extends Error {
    constructor(message, status, body) {
        super(message);
        this.name = 'AisongMakerError';
        this.status = status;
        this.body = body;
    }
}

function decodeJwtPayload(token) {
    try {
        const part = token.split('.')[1];
        const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        return JSON.parse(json);
    } catch {
        return null;
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function extractId(data) {
    if (!data) return null;
    if (typeof data === 'string') return data;
    return (
        data.id ??
        data.songId ??
        data.song_id ??
        data.generationId ??
        data.generation_id ??
        data.data?.id ??
        data.data?.songId ??
        data.data?.song_id ??
        data.data?.generationId ??
        null
    );
}

function isFinished(data) {
    const status = String(data?.status ?? data?.data?.status ?? '').toLowerCase();
    return ['succeeded', 'success', 'completed', 'done'].includes(status);
}

function isFailed(data) {
    const status = String(data?.status ?? data?.data?.status ?? '').toLowerCase();
    return ['failed', 'error', 'canceled', 'cancelled'].includes(status);
}

function generateTempEmail() {
    const chars = 'abcdefghijklmnopqrstuvwxyz';
    let name = '';
    for (let i = 0; i < 8; i++) name += chars[Math.floor(Math.random() * chars.length)];
    const domain = TEMPMAIL_DOMAINS[Math.floor(Math.random() * TEMPMAIL_DOMAINS.length)];
    return `${name}${Date.now().toString(36)}@${domain}`;
}

function extractVerifyLink(text) {
    const matches = String(text || '').match(/https:\/\/[^\s"'<>]+/g) || [];
    return (
        matches
            .map(u => u.replace(/&amp;/g, '&').replace(/[.,;:)\]]+$/, ''))
            .find(u => /\/auth\/v1\/verify\?/.test(u)) || null
    );
}

async function waitForVerifyLink(address, { maxWaitMs = 120000, intervalMs = 2500 } = {}) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        try {
            const listRes = await fetch(`${TEMPMAIL_API}/api/emails?address=${encodeURIComponent(address)}`);
            const list = await listRes.json();
            if (Array.isArray(list) && list.length > 0) {
                for (const item of list) {
                    const detailRes = await fetch(`${TEMPMAIL_API}/api/emails/${item.id}`);
                    const detail = await detailRes.json();
                    const link = extractVerifyLink(detail.text_body) || extractVerifyLink(detail.html_body);
                    if (link) return link;
                }
            }
        } catch {}
        await sleep(intervalMs);
    }
    return null;
}

class AisongMakerClient {
    constructor({ accessToken, refreshToken, anonKey, onSessionUpdate } = {}) {
        this.accessToken = accessToken || process.env.AISONG_ACCESS_TOKEN || '';
        this.refreshToken = refreshToken || process.env.AISONG_REFRESH_TOKEN || '';
        this.anonKey = anonKey || process.env.AISONG_ANON_KEY || DEFAULT_ANON_KEY;
        this.onSessionUpdate = onSessionUpdate || null;
        this._refreshing = null;
    }

    setSession({ accessToken, refreshToken } = {}) {
        if (accessToken) this.accessToken = accessToken;
        if (refreshToken) this.refreshToken = refreshToken;
    }

    get userId() {
        return decodeJwtPayload(this.accessToken)?.sub ?? null;
    }

    get cookieHeader() {
        const session = [this.accessToken, this.refreshToken, null, null, null];
        return `${COOKIE_NAME}=${encodeURIComponent(JSON.stringify(session))}`;
    }

    async ensureSession({ minCredit = 10, forceNew = false, onStatus = () => {} } = {}) {
        onStatus('Memeriksa akun');
        if (!forceNew) {
            const payload = decodeJwtPayload(this.accessToken);
            const now = Math.floor(Date.now() / 1000);
            let sessionOk = false;
            if (this.accessToken && this.refreshToken && payload?.exp && payload.exp > now + 60) {
                sessionOk = true;
            } else if (this.refreshToken && this.accessToken) {
                try {
                    await this.refreshSession();
                    sessionOk = true;
                } catch {}
            }
            if (sessionOk) {
                try {
                    const profile = await this.getProfile();
                    const credit = Number(profile?.credit ?? 0);
                    if (credit >= minCredit) {
                        return { email: profile?.email || payload?.email || null, fresh: false, credit };
                    }
                } catch {}
            }
        }
        const created = await this.autoLogin({ onStatus });
        return { ...created, credit: 20 };
    }

    async autoLogin({ maxWaitMs = 120000, intervalMs = 2500, email, onStatus = () => {} } = {}) {
        onStatus('Create new akun');
        const address = email || generateTempEmail();

        const verifier = crypto.randomBytes(32).toString('base64url');
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        const callbackUrl = `${BASE_URL}/api/auth/callback?redirect=/&referral_url=/`;

        const sendRes = await fetch(`${SUPABASE_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(callbackUrl)}`, {
            method: 'POST',
            headers: {
                apikey: this.anonKey,
                'content-type': 'application/json',
                origin: BASE_URL
            },
            body: JSON.stringify({
                email: address,
                data: {},
                create_user: true,
                gotrue_meta_security: {},
                code_challenge: challenge,
                code_challenge_method: 's256'
            })
        });
        if (!sendRes.ok) {
            const text = await sendRes.text();
            throw new AisongMakerError('Failed to send verification email', sendRes.status, text);
        }

        onStatus('Menunggu email verifikasi');
        const link = await waitForVerifyLink(address, { maxWaitMs, intervalMs });
        if (!link) {
            throw new AisongMakerError('Verification email did not arrive', 408, { email: address });
        }

        onStatus('Verifikasi akun');
        const verifyRes = await fetch(link, { redirect: 'manual' });
        const location = verifyRes.headers.get('location') || '';

        let accessToken = null;
        let refreshToken = null;

        if (location.includes('/api/auth/callback')) {
            const cbRes = await fetch(location, {
                redirect: 'manual',
                headers: { cookie: `${COOKIE_NAME}-code-verifier=${verifier}` }
            });
            const setCookies =
                typeof cbRes.headers.getSetCookie === 'function'
                    ? cbRes.headers.getSetCookie()
                    : [cbRes.headers.get('set-cookie') || ''];
            const rawCookie = setCookies.find(c => c.startsWith(`${COOKIE_NAME}=`));
            if (rawCookie) {
                try {
                    const raw = decodeURIComponent(rawCookie.split(';')[0].slice(COOKIE_NAME.length + 1));
                    const session = JSON.parse(raw);
                    if (Array.isArray(session)) {
                        accessToken = session[0];
                        refreshToken = session[1];
                    } else {
                        accessToken = session.access_token;
                        refreshToken = session.refresh_token;
                    }
                } catch {}
            }
        }

        if (!accessToken) {
            const hash = location.includes('#') ? location.split('#')[1] : '';
            const params = new URLSearchParams(hash);
            accessToken = params.get('access_token');
            refreshToken = params.get('refresh_token');
        }
        if (!accessToken) {
            throw new AisongMakerError('Account verification failed', verifyRes.status, { email: address });
        }

        this.accessToken = accessToken;
        this.refreshToken = refreshToken || '';
        if (this.onSessionUpdate) {
            this.onSessionUpdate({ accessToken: this.accessToken, refreshToken: this.refreshToken, email: address });
        }
        return { email: address, accessToken: this.accessToken, refreshToken: this.refreshToken, fresh: true };
    }

    async refreshSession() {
        if (!this.refreshToken) {
            throw new AisongMakerError('refreshToken is empty. Set AISONG_REFRESH_TOKEN.', 401);
        }
        if (this._refreshing) return this._refreshing;

        this._refreshing = (async () => {
            const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
                method: 'POST',
                headers: {
                    apikey: this.anonKey,
                    'content-type': 'application/json',
                    accept: '*/*'
                },
                body: JSON.stringify({ refresh_token: this.refreshToken })
            });
            const text = await res.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch {
                data = text;
            }
            if (!res.ok || !data?.access_token) {
                throw new AisongMakerError('Failed to refresh Supabase session', res.status, data);
            }
            this.accessToken = data.access_token;
            if (data.refresh_token) this.refreshToken = data.refresh_token;
            if (this.onSessionUpdate) {
                this.onSessionUpdate({
                    accessToken: this.accessToken,
                    refreshToken: this.refreshToken
                });
            }
            return data;
        })().finally(() => {
            this._refreshing = null;
        });

        return this._refreshing;
    }

    async _request(path, { method = 'GET', body, headers = {}, auth = true, retry = true } = {}) {
        if (!this.accessToken) {
            throw new AisongMakerError('accessToken is empty. Set AISONG_ACCESS_TOKEN.', 401);
        }
        const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
        const finalHeaders = {
            accept: 'application/json, text/plain, */*',
            ...BROWSER_HEADERS,
            Referer: `${BASE_URL}/en/tools/lyrics-to-song`,
            ...headers
        };
        if (auth) finalHeaders.cookie = this.cookieHeader;
        if (body !== undefined && !finalHeaders['content-type']) {
            finalHeaders['content-type'] = 'application/json';
        }
        if (auth) finalHeaders.authorization = `Bearer ${this.accessToken}`;

        const res = await fetch(url, {
            method,
            headers: finalHeaders,
            body: body === undefined ? undefined : JSON.stringify(body)
        });

        if (res.status === 401 && retry && this.refreshToken) {
            await this.refreshSession();
            return this._request(path, { method, body, headers, auth, retry: false });
        }

        const text = await res.text();
        let data = text;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {}
        if (!res.ok) {
            const message =
                (data && typeof data === 'object' && (data.error || data.message)) || `Request failed (${res.status})`;
            throw new AisongMakerError(String(message), res.status, data);
        }
        return data;
    }

    _supabase(path, options = {}) {
        return this._request(`${SUPABASE_URL}${path}`, {
            ...options,
            headers: {
                apikey: this.anonKey,
                accept: options.headers?.accept || '*/*',
                'x-client-info': '@supabase/auth-helpers-nextjs@0.10.0',
                ...options.headers
            }
        });
    }

    createSong({
        lyrics,
        title = 'Random Title',
        styles = 'Pop',
        excludeStyles = '',
        voice = '',
        instrumental = false,
        model = 6,
        type = 2,
        referenceSongUrl = null,
        coverSongAudioId = null,
        extendUploadSongAudioId = null,
        extendStart = null,
        addVocalsAudioId = null,
        addInstrumentalAudioId = null,
        referenceSongDuration = null
    }) {
        if (!lyrics) throw new AisongMakerError('lyrics is required', 400);
        return this._request('/api/gen/lyrics-to-song-linlong', {
            method: 'POST',
            body: {
                model,
                lyrics,
                title,
                styles,
                excludeStyles,
                voice,
                instrumental,
                type,
                referenceSongUrl,
                coverSongAudioId,
                extendUploadSongAudioId,
                extendStart,
                addVocalsAudioId,
                addInstrumentalAudioId,
                referenceSongDuration
            }
        });
    }

    getSongStatus(id) {
        if (!id) throw new AisongMakerError('song id is required', 400);
        return this._request(`/api/gen/lyrics-to-song-linlong/${encodeURIComponent(id)}`);
    }

    async waitForSong(id, { intervalMs = 3000, timeoutMs = 300000, onProgress } = {}) {
        const deadline = Date.now() + timeoutMs;
        while (true) {
            const data = await this.getSongStatus(id);
            if (onProgress) onProgress(data);
            if (isFinished(data)) return data;
            if (isFailed(data)) {
                throw new AisongMakerError('Song generation failed', 422, data);
            }
            if (Date.now() >= deadline) {
                throw new AisongMakerError('Timed out waiting for song completion', 408, data);
            }
            await sleep(intervalMs);
        }
    }

    async generateSong(options = {}) {
        const { intervalMs, timeoutMs, onProgress, ...payload } = options;
        const created = await this.createSong(payload);
        if (isFinished(created)) return created;
        const id = extractId(created);
        if (!id) {
            throw new AisongMakerError('Response did not include a song id', 502, created);
        }
        return this.waitForSong(id, { intervalMs, timeoutMs, onProgress });
    }

    getProfile() {
        const uid = this.userId;
        if (!uid) throw new AisongMakerError('userId not found in token', 401);
        return this._supabase(`/rest/v1/profiles?select=*&id=eq.${uid}`, {
            headers: { accept: 'application/vnd.pgrst.object+json', 'accept-profile': 'public' }
        });
    }

    getSongs({ limit = 20, offset = 0, statuses = ['succeeded', 'ready'] } = {}) {
        const uid = this.userId;
        if (!uid) throw new AisongMakerError('userId not found in token', 401);
        const statusList = statuses.join(',');
        const query =
            `/rest/v1/songs?select=*&user_id=eq.${uid}` +
            `&status=in.(${encodeURIComponent(statusList).replace(/%2C/g, ',')})` +
            `&order=created_at.desc&offset=${offset}&limit=${limit}`;
        return this._supabase(query, { headers: { 'accept-profile': 'public' } });
    }

    getSongById(id) {
        if (!id) throw new AisongMakerError('song id is required', 400);
        return this._supabase(`/rest/v1/songs?select=*&id=eq.${encodeURIComponent(id)}`, {
            headers: { 'accept-profile': 'public' }
        });
    }
}

const client = new AisongMakerClient({
    onSessionUpdate: ({ accessToken, refreshToken }) => {
        process.env.AISONG_ACCESS_TOKEN = accessToken;
        process.env.AISONG_REFRESH_TOKEN = refreshToken;
    }
});

export async function ensureAisongSession(options = {}) {
    const session = await client.ensureSession(options);
    return {
        ...session,
        accessToken: client.accessToken,
        refreshToken: client.refreshToken
    };
}

export function syncAisongSession(session = {}) {
    client.setSession(session);
    if (session.accessToken) process.env.AISONG_ACCESS_TOKEN = session.accessToken;
    if (session.refreshToken) process.env.AISONG_REFRESH_TOKEN = session.refreshToken;
}

const generateSong = (...args) => client.generateSong(...args);
const getSongs = (...args) => client.getSongs(...args);
const getSongById = (...args) => client.getSongById(...args);

function parseSongInput(raw) {
    const result = {
        title: '',
        styles: '',
        instrumental: null,
        excludeStyles: '',
        voice: '',
        lyrics: ''
    };

    const lines = raw.split(/\r?\n/);
    let inLyrics = false;
    const lyricsLines = [];

    for (const line of lines) {
        if (inLyrics) {
            lyricsLines.push(line);
            continue;
        }

        const match = line.match(
            /^\s*(judul|title|style|styles|genre|instrumental|exclude|excludestyles|voice|lirik|lyrics)\s*:\s*(.*)$/i
        );
        if (!match) {
            if (line.trim()) lyricsLines.push(line);
            continue;
        }

        const key = match[1].toLowerCase();
        const val = match[2].trim();

        if (key === 'judul' || key === 'title') {
            result.title = val;
        } else if (key === 'style' || key === 'styles' || key === 'genre') {
            result.styles = val;
        } else if (key === 'instrumental') {
            if (/^(true|yes|ya|1)$/i.test(val)) result.instrumental = true;
            else if (/^(false|no|tidak|0)$/i.test(val)) result.instrumental = false;
        } else if (key === 'exclude' || key === 'excludestyles') {
            result.excludeStyles = val;
        } else if (key === 'voice') {
            result.voice = val;
        } else if (key === 'lirik' || key === 'lyrics') {
            inLyrics = true;
            if (val) lyricsLines.push(val);
        }
    }

    result.lyrics = lyricsLines.join('\n').trim();

    if (!result.lyrics) {
        result.instrumental = true;
        result.lyrics = '[Instrumental]';
    } else if (result.instrumental === null) {
        result.instrumental = false;
    }

    if (!result.styles) {
        result.styles = RANDOM_STYLES[Math.floor(Math.random() * RANDOM_STYLES.length)];
    }

    if (!result.title) {
        result.title = `AI Song ${Math.floor(1000 + Math.random() * 9000)}`;
    }

    return result;
}

function extractAudioItems(data) {
    const candidates = [];
    const pushItem = item => {
        if (!item || typeof item !== 'object') return;
        const url =
            item.audio_url || item.audioUrl || item.url || item.mp3_url || item.mp3Url || item.song_url || item.songUrl;
        if (typeof url === 'string' && url.startsWith('http')) {
            candidates.push({
                url,
                title: item.title || item.name || null,
                duration: item.duration || null,
                cover: item.image_url || item.imageUrl || item.cover_url || item.cover || item.img_url || null
            });
        }
    };

    if (Array.isArray(data?.data)) data.data.forEach(pushItem);
    else if (Array.isArray(data?.songs)) data.songs.forEach(pushItem);
    else if (Array.isArray(data?.result)) data.result.forEach(pushItem);
    else if (data?.data && typeof data.data === 'object') pushItem(data.data);
    pushItem(data);

    return candidates;
}

export default plugin('buatlagu', 'songmaker', 'createsong')
    .in('ai')
    .desc('Generate an AI song from lyrics or instrumental prompt')
    .prefixOnly()
    .ai({
        trigger: 'User asks to generate/create a song from lyrics or instrumental',
        examples: ['buatlagu title: Sunset style: Pop lyrics: ...'],
        args: { text: 'Song format input' }
    })
    .run(async (sock, { body, reply, typing, from, m }) => {
        const raw = getArgs(body);
        if (!raw || !raw.trim()) {
            return reply(INTRO_TEXT);
        }

        const parsed = parseSongInput(raw);

        await typing();
        const header =
            `⏳ *Generating your song...*\n\n` +
            `• *Title:* ${parsed.title}\n` +
            `• *Style:* ${parsed.styles}\n` +
            `• *Instrumental:* ${parsed.instrumental ? 'true' : 'false'}\n` +
            `_This usually takes about 30–120 seconds._`;

        const bar = new ProgressMessage(sock, from ?? m?.chat, m);
        const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
        const startedAt = Date.now();
        let status = 'Menyiapkan';
        let frame = 0;
        const render = () =>
            `${header}\n\n${spinner[frame++ % spinner.length]} ${status}... (${Math.floor((Date.now() - startedAt) / 1000)}s)`;
        const refresh = () => bar.update(render(), null).catch(() => {});
        const setStatus = text => {
            status = text;
            bar.update(render(), null, true).catch(() => {});
        };
        await bar.start(render()).catch(() => {});
        const timer = setInterval(refresh, 3000);
        const finish = text => {
            clearInterval(timer);
            return bar.done(`${header}\n\n${text}`);
        };

        try {
            const session = await client.ensureSession({ onStatus: setStatus });
            if (session.fresh) {
                console.log('[buatlagu] akun otomatis dibuat:', session.email);
            }

            const payload = {
                lyrics: parsed.lyrics,
                title: parsed.title,
                styles: parsed.styles,
                excludeStyles: parsed.excludeStyles,
                voice: parsed.voice,
                instrumental: parsed.instrumental
            };

            setStatus('Generating lagu');
            let data;
            try {
                data = await generateSong(payload);
            } catch (e) {
                if (/enough credit/i.test(e?.message || '')) {
                    console.log('[buatlagu] kredit habis, buat akun baru...');
                    const freshSession = await client.ensureSession({ forceNew: true, onStatus: setStatus });
                    setStatus('Generating lagu');
                    console.log('[buatlagu] akun otomatis dibuat:', freshSession.email);
                    data = await generateSong(payload);
                } else {
                    throw e;
                }
            }

            let items = extractAudioItems(data);

            if (!items.length) {
                setStatus('Mengambil file audio');
                const songId = extractId(data);
                if (songId) {
                    try {
                        const detail = await getSongById(songId);
                        items = extractAudioItems({ data: detail });
                    } catch {}
                }

                for (let i = 0; i < 10 && !items.length; i++) {
                    if (i) await sleep(3000);
                    try {
                        const latest = await getSongs({ limit: 2 });
                        items = extractAudioItems({ data: latest });
                    } catch {}
                }
            }

            if (!items.length) {
                await finish('❌ Audio tidak ditemukan');
                return reply(
                    `⚠️ Song generation finished, but no audio URL was found in the API response.\n` +
                        `\`\`\`${JSON.stringify(data).slice(0, 500)}\`\`\``
                );
            }

            await finish('✅ Berhasil, mengirim lagu');
            const chatId = from ?? m?.chat;
            for (const item of items) {
                const caption =
                    `🎵 *${item.title || parsed.title}*\n` +
                    `• *Style:* ${parsed.styles}\n` +
                    `• *Instrumental:* ${parsed.instrumental ? 'true' : 'false'}`;

                await sock.sendMessage(
                    chatId,
                    {
                        audio: { url: item.url },
                        mimetype: 'audio/mpeg',
                        fileName: `${(item.title || parsed.title).replace(/[^\w\s-]/g, '_')}.mp3`,
                        ptt: false
                    },
                    { quoted: m }
                );
                await reply(caption);
            }
        } catch (e) {
            console.error(e);
            await finish('❌ Gagal');
            await reply(msg('fail.generic', { msg: e.message }));
        }
    });
