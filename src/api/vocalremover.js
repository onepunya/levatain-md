const BASE = 'https://myedit.online';
const UA =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';
const PUBLIC_KEY =
    'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtvujIyahk6iftVcwDe/N2IN6f6YDebIE/y9HlOe78HjywtLB4f39MkBJyQItum8IaoPn+cS2JHTDG9oGgSuE47kLqVQH51rZ7Aw+L19Sv8B+8p7CsDDtOM2QjR7ypa/cAugt0ao0t9eH+vMkiMhsYkZ6uvUDgod+KskwjyDTaGXlAlSc8Orztn44xsGSCxUz86lgsuzRE0VHPYdVHYYMV8xT3qhExvtNobu2z2wxRUM4TLN397CkANGQLScnQlbG92MMVsFoSBrycSCjv6zUlBFMmnVR4l5m5CHGbe/2/iNXjhf1aA7XpJVZ/2HybuDUUDSjnsTNDqXU/p2++GT8WQIDAQAB';
const MIME = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    ogg: 'audio/ogg',
    opus: 'audio/ogg'
};

export class MyEditError extends Error {
    constructor(message, status) {
        super(message);
        this.name = 'MyEditError';
        this.status = status;
    }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const headers = () => ({
    'user-agent': UA,
    accept: 'application/json, text/plain, */*',
    origin: BASE,
    referer: `${BASE}/en/audio-editor/vocal-remover/edit`
});

async function call(url, step, init = {}) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000), ...init });
    if (!res.ok) throw new MyEditError(`${step} gagal (HTTP ${res.status})`, res.status);
    return res;
}

export async function removeVocals(buffer, { filename = 'audio.mp3', timeoutMs = 300000 } = {}) {
    if (!buffer?.length) throw new MyEditError('File audio kosong', 400);
    const ext = filename.split('.').pop().toLowerCase();

    const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const publicKey = await crypto.subtle.importKey(
        'spki',
        Buffer.from(PUBLIC_KEY, 'base64'),
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        false,
        ['encrypt']
    );
    const gcm = (ts, sid = 0) => {
        const iv = new Uint8Array(12);
        const view = new DataView(iv.buffer);
        view.setBigUint64(0, BigInt(ts));
        view.setUint32(8, sid);
        return { name: 'AES-GCM', iv };
    };
    const encrypt = async (text, ts, sid) =>
        Buffer.from(await crypto.subtle.encrypt(gcm(ts, sid), aesKey, Buffer.from(text)));
    let last = 0;
    const nextTs = () => (last = Math.max(Date.now(), last + 1));

    const ts = nextTs();
    const rawKey = await crypto.subtle.exportKey('raw', aesKey);
    const form = new FormData();
    form.append(
        'receipt',
        (
            await encrypt(
                JSON.stringify({ product: 'MyEdit', version: '3.9.0', versiontype: '3.9.0', platform: 'web' }),
                ts
            )
        ).toString('base64')
    );
    form.append(
        'key',
        Buffer.from(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, rawKey)).toString('base64')
    );
    form.append('timestamp', String(ts));
    form.append('filename', filename);
    form.append('filesize', String(buffer.length));

    const session = await (
        await call(`${BASE}/audio/effect`, 'Buat sesi', { method: 'POST', headers: headers(), body: form })
    ).json();
    if (!session?.s_token || !session?.s_id) throw new MyEditError('Respons sesi tidak lengkap', 502);
    const token = Buffer.from(
        await crypto.subtle.decrypt(gcm(ts), aesKey, Buffer.from(session.s_token, 'base64'))
    ).toString();
    const sid = Number(session.s_id);
    const sessionUrl = async () => {
        const t = nextTs();
        return `${BASE}/audio/effect/${(await encrypt(token, t, sid)).toString('hex')}-${sid}-${t}`;
    };

    const { storage } = await (
        await call(`${await sessionUrl()}/storage/${session.mediaId}`, 'Ambil URL upload', { headers: headers() })
    ).json();
    if (!storage) throw new MyEditError('URL upload kosong', 502);
    await call(storage, 'Upload audio', {
        method: 'PUT',
        headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'user-agent': UA },
        body: buffer
    });

    const apply = new FormData();
    apply.append('effect', 'VocalRemoval');
    apply.append('source', String(session.mediaId));
    const task = await (
        await call(await sessionUrl(), 'Mulai proses', { method: 'PATCH', headers: headers(), body: apply })
    ).json();
    if (task?.task_id == null) throw new MyEditError('task_id tidak ada', 502);

    const deadline = Date.now() + timeoutMs;
    await sleep(Math.min((task.polling?.delay || 4) * 1000, 10000));
    while (Date.now() < deadline) {
        const status = await (
            await call(`${await sessionUrl()}/${task.task_id}`, 'Cek status', { headers: headers() })
        ).json();
        if (status?.status === 'Done') {
            const files = status.files || [];
            const vocal = files.find(f => /vocal/i.test(f.name || '')) || files.find(f => f.mediaId === 2);
            const music = files.find(f => /music|instrument/i.test(f.name || '')) || files.find(f => f.mediaId === 3);
            if (!vocal?.url && !music?.url) throw new MyEditError('Selesai tanpa file hasil', 502);
            return { vocal, music };
        }
        if (['Error', 'Failed', 'Cancelled', 'Aborted', 'Timeout', 'Unsupported'].includes(status?.status)) {
            throw new MyEditError(`Proses gagal: ${status.status}`, 422);
        }
        await sleep(3000);
    }
    throw new MyEditError('Timeout menunggu hasil', 408);
}
