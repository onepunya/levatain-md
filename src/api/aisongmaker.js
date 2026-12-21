const BASE_URL = 'https://www.aisongmaker.io';
const SUPABASE_URL = 'https://yeppcqwsdijdkjlsesnl.supabase.co';

const DEFAULT_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InllcHBjcXdzZGlqZGtqbHNlc25sIiwicm9sZSI6ImFub24iLCJpYXQiOjE3MzQ2MjQwOTUsImV4cCI6MjA1MDIwMDA5NX0.A6BT-UIcCeKCCA4v-tdg4hFFOe_Qri4PvsM9aaw3h0k';

const COOKIE_NAME = 'sb-yeppcqwsdijdkjlsesnl-auth-token';

const BROWSER_HEADERS = {
    'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
    'sec-ch-ua': '"Chromium";v="137", "Not/A)Brand";v="24"',
    'sec-ch-ua-mobile': '?1',
    'sec-ch-ua-platform': '"Android"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin'
};

export class AisongMakerError extends Error {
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

function unwrapData(res) {
    return res && typeof res === 'object' && res.data !== undefined ? res.data : res;
}

export class AisongMakerClient {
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

    async refreshSession() {
        if (!this.refreshToken) {
            throw new AisongMakerError('refreshToken kosong. Set AISONG_REFRESH_TOKEN.', 401);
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
                throw new AisongMakerError('Gagal refresh sesi Supabase', res.status, data);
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
            throw new AisongMakerError('accessToken kosong. Set AISONG_ACCESS_TOKEN.', 401);
        }
        const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
        const finalHeaders = {
            accept: 'application/json, text/plain, */*',
            ...BROWSER_HEADERS,
            Referer: `${BASE_URL}/id/tools/lyrics-to-song`,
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
                (data && typeof data === 'object' && (data.error || data.message)) || `Request gagal (${res.status})`;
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

    checkin() {
        return this._request('/api/checkin', { headers: { accept: '*/*' } });
    }

    getVibeSeeds() {
        return this._request('/api/vibe-seeds');
    }

    getAiSingers() {
        return this._request('/api/ai-singers');
    }

    getAlbums() {
        return this._request('/api/albums');
    }

    createSong({
        lyrics,
        title = 'Judul. Random',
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
        if (!lyrics) throw new AisongMakerError('lyrics wajib diisi', 400);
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
        if (!id) throw new AisongMakerError('id lagu wajib diisi', 400);
        return this._request(`/api/gen/lyrics-to-song-linlong/${encodeURIComponent(id)}`);
    }

    async waitForSong(id, { intervalMs = 3000, timeoutMs = 300000, onProgress } = {}) {
        const deadline = Date.now() + timeoutMs;
        while (true) {
            const data = await this.getSongStatus(id);
            if (onProgress) onProgress(data);
            if (isFinished(data)) return data;
            if (isFailed(data)) {
                throw new AisongMakerError('Generasi lagu gagal', 422, data);
            }
            if (Date.now() >= deadline) {
                throw new AisongMakerError('Timeout menunggu lagu selesai', 408, data);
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
            throw new AisongMakerError('Respons tidak berisi id lagu', 502, created);
        }
        return this.waitForSong(id, { intervalMs, timeoutMs, onProgress });
    }

    async presignSongUpload({ fileName = 'audio.mp3', fileType = 'audio/mpeg', fileHeader = '' } = {}) {
        const res = await this._request('/api/songPreSignUrl', {
            method: 'POST',
            headers: { Referer: `${BASE_URL}/ai-song-cover-generator` },
            body: { method: 'POST', fileType, fileName, fileHeader }
        });
        return unwrapData(res);
    }

    async uploadSongAudio(buffer, fileName = 'audio.mp3', fileType = 'audio/mpeg') {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            throw new AisongMakerError('Buffer audio kosong', 400);
        }
        const fileHeader = buffer.subarray(0, 16).toString('base64');
        const pre = await this.presignSongUpload({ fileName, fileType, fileHeader });
        const signedUrl = pre?.signedUrl || pre?.url;
        const publicUrl = pre?.url;
        if (!signedUrl || !publicUrl) {
            throw new AisongMakerError('Respons presign tidak lengkap', 502, pre);
        }
        const put = await fetch(signedUrl, {
            method: 'PUT',
            headers: { 'content-type': fileType || 'audio/mpeg' },
            body: buffer
        });
        if (!put.ok) {
            throw new AisongMakerError(`Upload audio gagal (${put.status})`, put.status, await put.text());
        }
        return { url: publicUrl, signedUrl };
    }

    async createSongCover({
        url,
        voiceModel,
        voiceModelKey,
        title = 'Untitled',
        imgUrl = '',
        fee = 10,
        channelId = 11
    } = {}) {
        if (!url) throw new AisongMakerError('url audio wajib diisi', 400);
        if (!voiceModel || !voiceModelKey) {
            throw new AisongMakerError('voiceModel dan voiceModelKey wajib diisi', 400);
        }
        const endpoint = Number(channelId) === 11 ? '/api/song-cover-l' : '/api/song-cover';
        const res = await this._request(endpoint, {
            method: 'POST',
            headers: { Referer: `${BASE_URL}/ai-song-cover-generator` },
            body: {
                isCustomVoiceModel: false,
                isUrlLink: false,
                url,
                urlLink: '',
                voiceModel,
                voiceModelKey,
                title,
                imgUrl,
                fee
            }
        });
        return unwrapData(res);
    }

    async getSongCover(id, { channelId = 11 } = {}) {
        if (!id) throw new AisongMakerError('id cover wajib diisi', 400);
        const endpoint = Number(channelId) === 11 ? '/api/song-cover-l' : '/api/song-cover';
        const res = await this._request(`${endpoint}/${encodeURIComponent(id)}`, {
            headers: { Referer: `${BASE_URL}/tools/ai-song-cover` }
        });
        return unwrapData(res);
    }

    async waitForSongCover(id, { intervalMs = 3000, timeoutMs = 300000, onProgress, channelId = 11 } = {}) {
        const deadline = Date.now() + timeoutMs;
        while (true) {
            const data = await this.getSongCover(id, { channelId });
            if (onProgress) onProgress(data);
            if (isFinished(data)) return data;
            if (isFailed(data)) {
                const reason = data?.error || data?.message || 'Song cover gagal';
                throw new AisongMakerError(String(reason), 422, data);
            }
            if (Date.now() >= deadline) {
                throw new AisongMakerError('Timeout menunggu song cover selesai', 408, data);
            }
            await sleep(intervalMs);
        }
    }

    async generateSongCover({
        audio,
        fileName = 'audio.mp3',
        fileType = 'audio/mpeg',
        voice,
        title = 'Untitled',
        fee = 10,
        intervalMs,
        timeoutMs,
        onProgress
    } = {}) {
        if (!voice?.id || !voice?.key) {
            throw new AisongMakerError('Data model suara tidak lengkap', 400, voice);
        }
        const uploaded = await this.uploadSongAudio(audio, fileName, fileType);
        const created = await this.createSongCover({
            url: uploaded.url,
            voiceModel: voice.id,
            voiceModelKey: voice.key,
            title,
            imgUrl: voice.img || '',
            fee,
            channelId: voice.channel_id ?? 11
        });
        const id = extractId(created);
        if (!id) {
            throw new AisongMakerError('Respons tidak berisi id cover', 502, created);
        }
        const data = await this.waitForSongCover(id, {
            intervalMs,
            timeoutMs,
            onProgress,
            channelId: voice.channel_id ?? 11
        });
        return { ...data, id };
    }

    getUser() {
        return this._request(`${SUPABASE_URL}/auth/v1/user`, {
            headers: { apikey: this.anonKey, accept: '*/*', 'x-supabase-api-version': '2024-01-01' }
        });
    }

    getProfile() {
        const uid = this.userId;
        if (!uid) throw new AisongMakerError('userId tidak ditemukan di token', 401);
        return this._supabase(`/rest/v1/profiles?select=*&id=eq.${uid}`, {
            headers: { accept: 'application/vnd.pgrst.object+json', 'accept-profile': 'public' }
        });
    }

    getSongs({ limit = 20, offset = 0, statuses = ['succeeded', 'ready'] } = {}) {
        const uid = this.userId;
        if (!uid) throw new AisongMakerError('userId tidak ditemukan di token', 401);
        const statusList = statuses.join(',');
        const query =
            `/rest/v1/songs?select=*&user_id=eq.${uid}` +
            `&status=in.(${encodeURIComponent(statusList).replace(/%2C/g, ',')})` +
            `&order=created_at.desc&offset=${offset}&limit=${limit}`;
        return this._supabase(query, { headers: { 'accept-profile': 'public' } });
    }
}

let defaultClient = null;

export function getDefaultClient() {
    if (!defaultClient) {
        defaultClient = new AisongMakerClient({
            onSessionUpdate: ({ accessToken, refreshToken }) => {
                process.env.AISONG_ACCESS_TOKEN = accessToken;
                process.env.AISONG_REFRESH_TOKEN = refreshToken;
            }
        });
    }
    return defaultClient;
}

export const checkin = (...args) => getDefaultClient().checkin(...args);
export const getVibeSeeds = (...args) => getDefaultClient().getVibeSeeds(...args);
export const getAiSingers = (...args) => getDefaultClient().getAiSingers(...args);
export const getAlbums = (...args) => getDefaultClient().getAlbums(...args);
export const createSong = (...args) => getDefaultClient().createSong(...args);
export const getSongStatus = (...args) => getDefaultClient().getSongStatus(...args);
export const waitForSong = (...args) => getDefaultClient().waitForSong(...args);
export const generateSong = (...args) => getDefaultClient().generateSong(...args);
export const getUser = (...args) => getDefaultClient().getUser(...args);
export const getProfile = (...args) => getDefaultClient().getProfile(...args);
export const getSongs = (...args) => getDefaultClient().getSongs(...args);
export const refreshSession = (...args) => getDefaultClient().refreshSession(...args);
export const presignSongUpload = (...args) => getDefaultClient().presignSongUpload(...args);
export const uploadSongAudio = (...args) => getDefaultClient().uploadSongAudio(...args);
export const createSongCover = (...args) => getDefaultClient().createSongCover(...args);
export const getSongCover = (...args) => getDefaultClient().getSongCover(...args);
export const waitForSongCover = (...args) => getDefaultClient().waitForSongCover(...args);
export const generateSongCover = (...args) => getDefaultClient().generateSongCover(...args);
