import { config } from '../config.js';
import { solvePow, buildPowHeader } from './deepseek-pow.js';

const BASE = 'https://chat.deepseek.com';
const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';
const NON_RESPONSE = /THINK|SEARCH|READ|TIP/i;

const fail = (message, extra = {}) => Object.assign(new Error(message), extra);

const headers = (acc, powHeader) => ({
    accept: '*/*',
    'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
    authorization: `Bearer ${acc.token}`,
    'content-type': 'application/json',
    'user-agent': UA,
    origin: BASE,
    referer: `${BASE}/`,
    'sec-ch-ua': '"Chromium";v="137", "Not/A)Brand";v="24"',
    'sec-ch-ua-mobile': '?1',
    'sec-ch-ua-platform': '"Android"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
    'x-client-bundle-id': 'com.deepseek.chat',
    'x-client-locale': 'id',
    'x-client-platform': 'web',
    'x-client-timezone-offset': '25200',
    'x-client-version': process.env.DEEPSEEK_CLIENT_VERSION || '2.10.2',
    'x-device-id': acc.deviceId,
    ...(acc.cookie ? { cookie: acc.cookie } : {}),
    ...(powHeader ? { 'x-ds-pow-response': powHeader } : {}),
});

// Bungkus respons { code, msg, data: { biz_code, biz_msg, biz_data } }
const unwrap = (json) => {
    const code = json?.code;
    const biz = json?.data;
    if (code !== undefined && code !== 0) {
        throw fail(`DeepSeek: ${json.msg || `code ${code}`}`, { auth: code === 40003 || code === 40002 || /auth|token|login/i.test(String(json.msg || '')) });
    }
    if (biz && biz.biz_code !== undefined && biz.biz_code !== 0) throw fail(`DeepSeek: ${biz.biz_msg || `biz_code ${biz.biz_code}`}`);
    return biz?.biz_data ?? biz ?? json;
};

async function post(path, body, acc, signal, powHeader) {
    const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: headers(acc, powHeader), body: JSON.stringify(body ?? {}), signal });
    const type = res.headers.get('content-type') || '';
    if (res.status === 401) throw fail('DeepSeek: token ditolak (401)', { auth: true });
    if (!type.includes('json')) throw fail(`DeepSeek HTTP ${res.status} (${type || 'tanpa content-type'})${res.status === 403 || res.status === 405 ? ': kemungkinan diblokir WAF, isi DEEPSEEK_COOKIE' : ''}`);
    return unwrap(await res.json());
}

async function powFor(path, acc, signal) {
    const data = await post('/api/v0/chat/create_pow_challenge', { target_path: path }, acc, signal);
    const ch = data?.challenge;
    if (!ch?.challenge) throw fail('DeepSeek: challenge PoW kosong');
    const answer = await solvePow(ch);
    if (answer === null) throw fail('DeepSeek: PoW tidak terpecahkan');
    return buildPowHeader(ch, answer);
}

// Parser SSE yang toleran terhadap dua format: delta ala OpenAI dan JSON-patch (p/o/v) milik web app baru.
export function createStreamParser() {
    let buf = '';
    let event = '';
    let frags = [];
    let path = '';
    let legacy = '';
    let error = null;

    const frag = (idx) => (idx < 0 ? frags[frags.length + idx] : frags[idx]);

    const handle = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        const delta = obj.choices?.[0]?.delta;
        if (delta) {
            if (typeof delta.content === 'string' && delta.type !== 'thinking') legacy += delta.content;
            return;
        }
        if (!('v' in obj) && !('p' in obj)) return;
        const hasPath = typeof obj.p === 'string';
        if (hasPath) path = obj.p;
        const { o, v } = obj;
        if (!hasPath && v && typeof v === 'object' && !Array.isArray(v)) {
            const fr = v.response?.fragments;
            if (Array.isArray(fr)) frags = fr.map((f) => ({ ...f, content: f.content || '' }));
            return;
        }
        if (o === 'BATCH' && Array.isArray(v)) {
            const base = path;
            for (const sub of v) handle({ p: sub.p && base && !sub.p.startsWith(base) ? `${base}/${sub.p}` : sub.p, o: sub.o, v: sub.v });
            path = base; // BATCH tidak boleh menggeser path lanjutan {"v":"..."}
            return;
        }
        if (typeof v === 'string') {
            const m = /fragments\/(-?\d+)\/content$/.exec(path);
            if (m) {
                const f = frag(Number(m[1]));
                if (f) f.content = (o === 'SET' ? '' : f.content || '') + v;
            } else if (/(^|\/)response\/content$/.test(path)) legacy += v;
            return;
        }
        if (Array.isArray(v) && /(^|\/)fragments$/.test(path)) {
            const add = v.map((f) => ({ ...f, content: f.content || '' }));
            frags = o === 'SET' ? add : frags.concat(add);
        }
    };

    const line = (raw) => {
        const l = raw.replace(/\r$/, '');
        if (!l) { event = ''; return; }
        if (l.startsWith('event:')) { event = l.slice(6).trim(); return; }
        if (!l.startsWith('data:')) return;
        const data = l.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let obj;
        try { obj = JSON.parse(data); } catch { return; }
        if (event === 'hint' || event === 'toast') {
            if (obj.type === 'error' || obj.finish_reason) error = obj.content || obj.finish_reason || 'error';
            return;
        }
        if (['ready', 'update_session', 'title', 'close'].includes(event)) return;
        handle(obj);
    };

    return {
        push(chunk) {
            buf += chunk;
            let i;
            while ((i = buf.indexOf('\n')) !== -1) {
                line(buf.slice(0, i));
                buf = buf.slice(i + 1);
            }
        },
        end() { if (buf.trim()) line(buf); buf = ''; },
        result() {
            let text = frags.filter((f) => f.type === 'RESPONSE').map((f) => f.content).join('');
            if (!text) text = legacy || frags.filter((f) => !NON_RESPONSE.test(f.type || '')).map((f) => f.content).join('');
            return { text: text.replace(/\[citation:\d+\]/g, '').trim(), error };
        },
    };
}

export async function deepseekWebGenerate({ account, prompt, timeoutMs }) {
    const { thinking, search, deleteSession } = config.ai.deepseek;
    const { shumeiId } = account;
    if (!account?.token) throw fail('token DeepSeek kosong');
    const signal = AbortSignal.timeout(timeoutMs);

    const session = await post('/api/v0/chat_session/create', {}, account, signal);
    const sessionId = session?.id || session?.chat_session?.id;
    if (!sessionId) throw fail('DeepSeek: gagal membuat sesi chat');

    try {
        const pow = await powFor('/api/v0/chat/completion', account, signal);
        const res = await fetch(`${BASE}/api/v0/chat/completion`, {
            method: 'POST',
            headers: {
                ...headers(account, pow),
                ...(account.hifDliq ? { 'x-hif-dliq': account.hifDliq } : {}),
                ...(account.hifLeim ? { 'x-hif-leim': account.hifLeim } : {}),
            },
            body: JSON.stringify({
                chat_session_id: sessionId,
                parent_message_id: null,
                model_type: 'default',
                prompt,
                ref_file_ids: [],
                thinking_enabled: thinking,
                search_enabled: search,
                action: null,
                preempt: false,
                ...(shumeiId ? { shumei_device_id: shumeiId } : {}),
            }),
            signal,
        });
        const type = res.headers.get('content-type') || '';
        if (res.status === 401) throw fail('DeepSeek: token ditolak (401)', { auth: true });
        if (type.includes('json')) unwrap(await res.json()); // respons JSON biasa = error
        if (!res.ok || !res.body) throw fail(`DeepSeek HTTP ${res.status}`);

        const parser = createStreamParser();
        const decoder = new TextDecoder();
        let raw = '';
        for await (const chunk of res.body) {
            const s = decoder.decode(chunk, { stream: true });
            if (process.env.DEEPSEEK_DEBUG === 'true' && raw.length < 4000) raw += s;
            parser.push(s);
        }
        parser.end();
        if (process.env.DEEPSEEK_DEBUG === 'true') console.warn(`[deepseek] raw SSE:\n${raw}`);
        const { text, error } = parser.result();
        if (!text) throw fail(error ? `DeepSeek: ${error}` : 'DeepSeek mengembalikan balasan kosong');
        return text;
    } finally {
        if (deleteSession) {
            post('/api/v0/chat_session/delete', { chat_session_id: sessionId }, account, AbortSignal.timeout(15_000)).catch(() => {});
        }
    }
}

// Jalur resmi (opsional): API OpenAI-compatible dengan DEEPSEEK_API_KEY.
export async function deepseekApiGenerate({ messages, system, timeoutMs }) {
    const { apiKey, apiBase, apiModel } = config.ai.deepseek;
    if (!apiKey) throw fail('DEEPSEEK_API_KEY kosong');
    const res = await fetch(`${apiBase.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
            model: apiModel,
            messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') }))],
            temperature: 0.7,
            max_tokens: 8192,
        }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401) throw fail('DeepSeek API: key ditolak (401)', { auth: true });
    if (res.status === 402) throw fail('DeepSeek API: saldo habis (402)', { auth: true });
    if (res.status === 429) throw fail('DeepSeek API: rate limit');
    if (!res.ok) throw fail(`DeepSeek API HTTP ${res.status}`);
    const data = await res.json();
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!text) throw fail('DeepSeek API mengembalikan balasan kosong');
    return text;
}
