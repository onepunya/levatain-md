import { logger } from '../util/logger.js';
import { config } from '../config.js';
import { speechmaApi } from './speechma.js';

const NAGA_KEY = config.tts.nagaApiKey;
const NAGA_TTS_URL = 'https://api.naga.ac/v1/audio/speech';

// Model ':free' sudah deprecated di Naga. Bisa di-override lewat NAGA_TTS_MODEL di .env
// (satu model, atau beberapa dipisah koma → dicoba berurutan).
const NAGA_TTS_MODELS = (
    process.env.NAGA_TTS_MODEL || 'eleven-multilingual-v2,tts-1'
)
    .split(',')
    .map(m => m.trim())
    .filter(Boolean);

function isModelError(msg = '') {
    return /deprecat|not found|does not exist|unknown model|invalid model|no longer/i.test(msg);
}

function getDynamicInstructions(text) {
    if (text.endsWith('?') || text.includes('?')) {
        return 'Speak with an inquisitive, helpful, and curious tone.';
    } else if (text.includes('!') || text.toLowerCase().includes('hore')) {
        return 'Speak with high energy and excitement.';
    } else if (text.toLowerCase().includes('maaf') || text.toLowerCase().includes('sayang')) {
        return 'Speak with a soft, empathetic, and gentle tone.';
    }
    return 'Speak in a natural, clear, and neutral conversational tone.';
}

export const voiceApi = {
    /**
     * Speechma TTS (primary) – full auto captcha + rate-limit handling
     * voice example: 'ai-id-id-meditation-f' (Rina Indonesian)
     */
    speechma: async (text, voice) => {
        return speechmaApi.tts(text, { voice });
    },

    nagaTTS: async (text, voice = 'Shimmer', model) => {
        if (!NAGA_KEY) throw new Error('NAGA_API_KEY is not set in .env');
        if (!text || !text.trim()) throw new Error('TTS text is empty.');

        const models = model ? [model] : NAGA_TTS_MODELS;
        let lastErr;
        for (const m of models) {
            try {
                return await voiceApi._nagaRequest(text, voice, m);
            } catch (e) {
                lastErr = e;
                if (!isModelError(e.message)) throw e;
                logger.warn(`[tts] Naga model "${m}" ditolak (${e.message}), coba model lain...`);
            }
        }
        throw lastErr;
    },

    _nagaRequest: async (text, voice, model) => {
        const innya = getDynamicInstructions(text);

        let res;
        try {
            res = await fetch(NAGA_TTS_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${NAGA_KEY}`,
                },
                body: JSON.stringify({ model, voice, input: text, instructions: innya, speed: 1.0 }),
            });
        } catch (e) {
            throw new Error(`Naga TTS is unreachable: ${e.message}`);
        }

        const contentType = res.headers.get('content-type') || '';

        if (!res.ok || contentType.includes('application/json') || contentType.includes('text/')) {
            let msg = `Naga TTS error: HTTP ${res.status}`;
            try {
                const data = await res.json();
                msg = data.error?.message || data.message || msg;
            } catch {
                try {
                    msg = (await res.text()).slice(0, 200) || msg;
                } catch {}
            }
            throw new Error(msg);
        }

        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length < 100) throw new Error('Naga TTS returned empty/invalid audio.');
        return buffer;
    },

    elevenlabs: async (text, voice = 'bella', pitch = 0, speed = 0.9) => {
        if (!text || !text.trim()) throw new Error('TTS text is empty.');
        const url = `https://api.termai.cc/api/text2speech/elevenlabs?text=${encodeURIComponent(
            text
        )}&voice=${voice}&pitch=${pitch}&speed=${speed}&key=Bell409`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`ElevenLabs error: ${res.status}`);
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length < 100) throw new Error('ElevenLabs returned empty/invalid audio.');
        return buffer;
    },

    /**
     * Main entry point used by the bot.
     * Priority: Speechma → Naga → ElevenLabs
     * Auto fallback + rate-limit aware
     */
    generateVoiceNote: async (text, voice = 'Shimmer') => {
        if (!speechmaApi.isBlocked()) {
            try {
                const speechmaVoice =
                    voice === 'Shimmer' || voice === 'bella' || !voice
                        ? process.env.SPEECHMA_VOICE || 'ai-id-id-meditation-f'
                        : voice;

                const timeoutMs = Number(process.env.SPEECHMA_TIMEOUT_MS || 55000);
                const result = await Promise.race([
                    speechmaApi.tts(text, { voice: speechmaVoice, maxRetries: 5 }),
                    new Promise((_, rej) =>
                        setTimeout(() => rej(new Error(`Speechma timeout ${timeoutMs}ms`)), timeoutMs)
                    ),
                ]);
                return result;
            } catch (e) {
                logger.warn(`[tts] Speechma failed (${e.message}), trying Naga...`);
            }
        } else {
            logger.warn(
                `[tts] Speechma currently rate-limited (${speechmaApi.blockedSeconds()}s left), skipping`
            );
        }

        try {
            return await voiceApi.nagaTTS(text, voice);
        } catch (e) {
            logger.warn(`[tts] Naga failed (${e.message}), falling back to ElevenLabs...`);
        }

        return await voiceApi.elevenlabs(text);
    },
};
