/**
 * Speechma TTS – Fully automatic (no paid API key required)
 *
 * Captcha solver priority:
 *   1. Local Tesseract OCR  (gratis, npm i tesseract.js)
 *   2. 2Captcha             (opsional, kalau TWOCAPTCHA_KEY ada)
 *
 * Rate-limit detection + exponential backoff + auto retry
 */

import { logger } from '../util/logger.js';
import { config } from '../config.js';
import { createWorker } from 'tesseract.js';
import sharp from 'sharp';

// Speechma selalu minta kode 5 digit ("Please enter the 5-digit code")
const CAPTCHA_LEN = 5;

const BASE = 'https://speechma.com';
const DEFAULT_VOICE = process.env.SPEECHMA_VOICE || config.tts?.speechmaVoice || 'ai-id-id-meditation-f';

// Rate limit state
const rateLimit = {
    blockedUntil: 0,
    consecutiveFails: 0,
};

const HEADERS = {
    'accept': '*/*',
    'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
    'content-type': 'application/json',
    'origin': 'https://speechma.com',
    'referer': 'https://speechma.com/voice/rina-indonesian',
    'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
    'sec-ch-ua': '"Chromium";v="137", "Not/A)Brand";v="24"',
    'sec-ch-ua-mobile': '?1',
    'sec-ch-ua-platform': '"Android"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
};

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function isRateLimited(msg = '') {
    const m = String(msg).toLowerCase();
    return (
        m.includes('rate limit') ||
        m.includes('too many') ||
        m.includes('429') ||
        m.includes('busy') ||
        m.includes('quota') ||
        m.includes('limit exceeded') ||
        m.includes('try again later')
    );
}

// ───────────────────── Local OCR (Tesseract) ─────────────────────
let _worker = null;

async function getTesseractWorker() {
    if (_worker) return _worker;
    _worker = await createWorker('eng', 1, {
        logger: () => {},
    });
    await _worker.setParameters({
        tessedit_char_whitelist: '0123456789',
        tessedit_pageseg_mode: '7',
        user_defined_dpi: '300',
    });
    return _worker;
}

/**
 * Bikin beberapa versi gambar captcha yang sudah dibersihkan.
 * Noise/garis di captcha sering dibaca Tesseract sebagai digit ekstra
 * (itu penyebab hasil 6 digit), jadi kita coba beberapa preprocessing
 * lalu ambil yang hasilnya tepat 5 digit.
 */
async function buildVariants(buffer) {
    const base = () =>
        sharp(buffer)
            .flatten({ background: '#ffffff' })
            .grayscale()
            .resize({ height: 120, kernel: 'lanczos3' })
            .extend({ top: 16, bottom: 16, left: 24, right: 24, background: '#ffffff' })
            .normalize();

    const variants = [];
    const add = async (name, pipeline) => {
        try {
            variants.push({ name, buf: await pipeline.png().toBuffer() });
        } catch {
            /* variant gagal dibuat, lewati */
        }
    };

    await add('threshold-140', base().median(3).threshold(140));
    await add('threshold-110', base().median(3).threshold(110));
    await add('threshold-170', base().median(3).threshold(170));
    await add('sharpen', base().median(3).sharpen());
    await add('negate-threshold', base().negate().median(3).threshold(120));
    variants.push({ name: 'original', buf: buffer });
    return variants;
}

async function solveWithTesseract(base64Image) {
    const worker = await getTesseractWorker();
    const b64 = base64Image.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(b64, 'base64');

    const variants = await buildVariants(buffer);
    const votes = new Map();
    const seen = [];

    for (const v of variants) {
        let text = '';
        try {
            ({ data: { text } } = await worker.recognize(v.buf));
        } catch {
            continue;
        }
        const digits = (text || '').replace(/\D/g, '');
        seen.push(`${v.name}=${digits || '-'}`);

        if (digits.length === CAPTCHA_LEN) {
            const n = (votes.get(digits) || 0) + 1;
            votes.set(digits, n);
            // Dua versi sepakat → cukup yakin, langsung pakai
            if (n >= 2) return digits;
        }
    }

    if (votes.size > 0) {
        // Tidak ada yang sepakat; ambil yang suaranya terbanyak (urutan pertama kalau seri)
        return [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }

    const err = new Error(`OCR tidak menghasilkan ${CAPTCHA_LEN} digit (${seen.join(', ')})`);
    err.captcha = true;
    throw err;
}

// ───────────────────── 2Captcha (opsional) ─────────────────────
async function solveWith2Captcha(base64Image) {
    const apiKey = config.tts?.twoCaptchaKey || process.env.TWOCAPTCHA_KEY;
    if (!apiKey) throw new Error('TWOCAPTCHA_KEY tidak di-set');

    const body = base64Image.replace(/^data:image\/\w+;base64,/, '');
    const form = new URLSearchParams();
    form.append('key', apiKey);
    form.append('method', 'base64');
    form.append('body', body);
    form.append('json', '1');
    form.append('numeric', '1');
    form.append('min_len', String(CAPTCHA_LEN));
    form.append('max_len', String(CAPTCHA_LEN));

    const submitRes = await fetch('https://2captcha.com/in.php', { method: 'POST', body: form });
    const submitData = await submitRes.json();
    if (submitData.status !== 1) throw new Error('2Captcha submit gagal: ' + JSON.stringify(submitData));

    const id = submitData.request;
    for (let i = 0; i < 30; i++) {
        await sleep(3000);
        const res = await fetch(`https://2captcha.com/res.php?key=${apiKey}&action=get&id=${id}&json=1`);
        const data = await res.json();
        if (data.status === 1) return data.request;
        if (data.request !== 'CAPCHA_NOT_READY') throw new Error('2Captcha: ' + JSON.stringify(data));
    }
    throw new Error('2Captcha timeout');
}

// ───────────────────── Solver utama (auto pilih) ─────────────────────
async function solveCaptcha(base64Image) {
    try {
        const code = await solveWithTesseract(base64Image);
        logger.info(`[speechma] OCR lokal berhasil: ${code}`);
        return code;
    } catch (e) {
        logger.warn(`[speechma] OCR lokal gagal (${e.message}), coba 2Captcha...`);
    }

    const hasKey = !!(config.tts?.twoCaptchaKey || process.env.TWOCAPTCHA_KEY);
    if (hasKey) {
        const code = String(await solveWith2Captcha(base64Image)).replace(/\D/g, '');
        if (code.length !== CAPTCHA_LEN) {
            const err = new Error(`2Captcha mengembalikan "${code}" (bukan ${CAPTCHA_LEN} digit)`);
            err.captcha = true;
            throw err;
        }
        logger.info(`[speechma] 2Captcha berhasil: ${code}`);
        return code;
    }

    throw new Error(
        'Gagal solve captcha. Install tesseract.js (npm i tesseract.js) atau set TWOCAPTCHA_KEY'
    );
}

// ───────────────────── Speechma Core ─────────────────────
async function fetchCaptcha() {
    const res = await fetch(`${BASE}/com.api/captcha/captcha.php?t=${Date.now()}`, { headers: HEADERS });
    if (!res.ok) throw new Error(`Captcha GET failed: HTTP ${res.status}`);
    const data = await res.json();
    if (!data.success || !data.img || !data.token) throw new Error('Invalid captcha response');
    return data;
}

async function validateCaptcha(code, token) {
    const res = await fetch(`${BASE}/com.api/captcha/captcha.php`, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ code, token }),
    });

    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`Captcha validate HTTP ${res.status}: ${txt.slice(0, 120)}`);
    }

    const data = await res.json();
    const pass =
        data.captcha_pass ||
        data.pass ||
        data.token ||
        data.data?.captcha_pass ||
        data.result?.captcha_pass;

    if (!pass) {
        const err = new Error(
            data.success === false || data.error
                ? data.message || data.error || 'Captcha ditolak'
                : 'Tidak dapat captcha_pass'
        );
        err.captcha = true;
        throw err;
    }
    return pass;
}

async function createTtsJob(text, voice, captchaPass) {
    const res = await fetch(`${BASE}/com.api/studio-tts.php`, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ text, voice, captcha_pass: captchaPass }),
    });

    const ct = res.headers.get('content-type') || '';
    if (ct.includes('audio/')) {
        return { audio: Buffer.from(await res.arrayBuffer()) };
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error || data.success === false) {
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
    }
    if (!data.job_token) throw new Error('No job_token');
    return { jobToken: data.job_token };
}

async function pollJob(jobToken, maxAttempts = 24) {
    // Agresif di awal (1.2s), lalu pelan (2.5s) — total ~45s max
    for (let i = 0; i < maxAttempts; i++) {
        const res = await fetch(`${BASE}/com.api/studio-tts.php`, {
            method: 'POST',
            headers: HEADERS,
            body: JSON.stringify({ action: 'poll', job_token: jobToken }),
        });

        const ct = res.headers.get('content-type') || '';
        if (ct.includes('audio/mpeg') || ct.includes('audio/')) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length < 500) throw new Error('Audio terlalu kecil');
            return buf;
        }

        let data = {};
        try { data = await res.json(); } catch {}

        // Server bilang sibuk / error → anggap gagal biar fallback cepat
        const msg = String(data.message || data.error || data.status || '').toLowerCase();
        if (data.error || data.success === false) {
            throw new Error(data.message || data.error || 'Poll gagal');
        }
        if (msg.includes('busy') || msg.includes('queue full') || msg.includes('overloaded')) {
            throw new Error('Speechma sibuk / antrian penuh');
        }

        const interval = i < 6 ? 1200 : 2500;
        if (i === 0 || i === 3 || i === 8 || i === 15) {
            logger.info(`[speechma] processing... (${i + 1}/${maxAttempts})`);
        }
        await sleep(interval);
    }
    throw new Error('Polling timeout (~45s) — Speechma lambat');
}

// ───────────────────── Public API ─────────────────────
export const speechmaApi = {
    async tts(text, options = {}) {
        const voice = options.voice || DEFAULT_VOICE;
        const maxRetries = options.maxRetries ?? 5;

        if (!text?.trim()) throw new Error('TTS text kosong');

        const now = Date.now();
        if (now < rateLimit.blockedUntil) {
            const wait = Math.ceil((rateLimit.blockedUntil - now) / 1000);
            throw new Error(`Speechma rate-limited. Coba lagi dalam ~${wait}s`);
        }

        let lastError;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                logger.info(`[speechma] attempt ${attempt}/${maxRetries} | ${voice}`);

                const captcha = await fetchCaptcha();
                const code = await solveCaptcha(captcha.img);
                const captchaPass = await validateCaptcha(code, captcha.token);
                const job = await createTtsJob(text, voice, captchaPass);

                if (job.audio) {
                    rateLimit.consecutiveFails = 0;
                    return job.audio;
                }

                const audio = await pollJob(job.jobToken);
                rateLimit.consecutiveFails = 0;
                logger.info(`[speechma] sukses – ${(audio.length / 1024).toFixed(1)} KB`);
                return audio;

            } catch (err) {
                lastError = err;
                const msg = err.message || String(err);
                logger.warn(`[speechma] attempt ${attempt} gagal: ${msg}`);

                // Captcha salah/OCR meleset itu normal → jangan dihitung rate-limit
                if (!err.captcha) rateLimit.consecutiveFails++;

                if (isRateLimited(msg) || rateLimit.consecutiveFails >= 4) {
                    const backoff = Math.min(300, 30 * 2 ** (rateLimit.consecutiveFails - 1));
                    rateLimit.blockedUntil = Date.now() + backoff * 1000;
                    logger.warn(`[speechma] rate-limit → block ${backoff}s`);
                    throw new Error(`Speechma rate-limited (${backoff}s): ${msg}`);
                }

                if (attempt < maxRetries) {
                    await sleep(err.captcha ? 400 : 1500 + attempt * 1000);
                }
            }
        }

        throw lastError || new Error('Speechma gagal setelah semua retry');
    },

    isBlocked() {
        return Date.now() < rateLimit.blockedUntil;
    },

    blockedSeconds() {
        return Math.max(0, Math.ceil((rateLimit.blockedUntil - Date.now()) / 1000));
    },
};

export default speechmaApi;
