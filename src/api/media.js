import { logger } from '../util/logger.js';
import { config } from '../config.js';
import { sleep, uploadToUrl } from '../util/utils.js';
import { curlRequest } from './http.js';
import { ytHandler } from './youtube.js';
import { generateTechgrapple } from './techgrapple.js';

const fluxRetry = async (fn, max = 2) => {
    try {
        return await fn();
    } catch (e) {
        if (max <= 0) throw e;
        await sleep(2000);
        return fluxRetry(fn, max - 1);
    }
};

const generateFlux = prompt =>
    fluxRetry(async () => {
        const { default: axios } = await import('axios');
        const seed = Math.floor(Math.random() * 1000000);
        const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=768&model=flux&seed=${seed}&nologo=true`;

        const res = await axios.get(url, {
            responseType: 'arraybuffer',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'
            },
            timeout: 45000
        });

        const buffer = Buffer.from(res.data);
        if (buffer.length < 1000) throw new Error('NO_IMAGE_BUFFER: Hasil generate terlalu kecil / invalid');
        return buffer;
    });

export const mediaApi = {
    imagine: async prompt => {
        let txtz = prompt;
        try {
            const email = config.translateEmail ? `&de=${config.translateEmail}` : '';
            const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(prompt)}&langpair=id|en${email}`;
            const raw = await curlRequest('GET', url, {});
            const data = JSON.parse(raw);
            if (data?.responseData?.translatedText) txtz = data.responseData.translatedText;
        } catch (e) {
            logger.warn(`[imagine] Translate failed, using original prompt: ${e.message}`);
        }

        let buffer;
        try {
            buffer = await generateTechgrapple(txtz);
            if (buffer.length < 1000) throw new Error('Hasil terlalu kecil');
        } catch (e) {
            logger.warn(`[imagine] Techgrapple gagal, fallback ke Pollinations: ${e.message}`);
            buffer = await generateFlux(txtz);
        }
        if (!Buffer.isBuffer(buffer) || buffer.length < 1000) {
            throw new Error('Gambar hasil generate invalid.');
        }
        return buffer;
    },

    ytdl: async (url, format = 'mp4', onProgress) => await ytHandler.download(url, format, onProgress),
    ytplay: async (query, onProgress) => await ytHandler.play(query, onProgress),

    tiktok: async url => {
        const { default: axios } = await import('axios');
        const TIKWM = 'https://www.tikwm.com';
        const abs = u => (u && u.startsWith('/') ? `${TIKWM}${u}` : u);

        let res;
        for (let i = 0; i < 3; i++) {
            const { data } = await axios.get(`${TIKWM}/api/`, {
                params: { url },
                headers: {
                    'User-Agent':
                        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
                },
                timeout: 25000
            });
            res = data;
            if (data && data.code === 0 && data.data) break;
            if (i < 2) await sleep(1500);
        }

        if (!res || res.code !== 0 || !res.data) throw new Error(res?.msg || 'Failed to download TikTok.');

        const d = res.data;
        const media = abs(d.play) || abs(d.hdplay);
        if (!media) throw new Error('Video TikTok tidak ditemukan (kemungkinan postingan slideshow/foto).');

        return {
            title: d.title || '',
            author: d.author?.nickname || d.author?.unique_id || '',
            duration: d.duration,
            format: 'mp4',
            media,
            cover: abs(d.cover),
            size: d.size || 'unknown'
        };
    },

    removebg: async (input, mimetype = 'image/jpeg') => {
        const { default: axios } = await import('axios');

        let buffer;
        if (Buffer.isBuffer(input)) {
            buffer = input;
        } else if (typeof input === 'string') {
            const res = await axios.get(input, { responseType: 'arraybuffer', timeout: 30000 });
            buffer = Buffer.from(res.data);
            const ct = res.headers['content-type'];
            if (ct && ct.startsWith('image/')) mimetype = ct.split(';')[0].trim();
        } else {
            throw new Error('removebg: input harus Buffer atau URL string');
        }

        const mimeMap = {
            'image/jpeg': 'image/jpeg',
            'image/jpg': 'image/jpeg',
            'image/png': 'image/png',
            'image/webp': 'image/webp',
            'image/gif': 'image/gif'
        };
        const mime = mimeMap[mimetype] || 'image/jpeg';
        const ext = mime.split('/')[1] === 'jpeg' ? 'jpg' : mime.split('/')[1];
        const dataURL = `data:${mime};base64,${buffer.toString('base64')}`;

        const { data } = await axios.post(
            'https://background-remover.com/removeImageBackground',
            {
                encodedImage: dataURL,
                title: `image.${ext}`,
                mimeType: mime
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://background-remover.com',
                    Referer: 'https://background-remover.com/upload',
                    Accept: '*/*',
                    'User-Agent':
                        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36'
                },
                timeout: 60000,
                maxContentLength: 50 * 1024 * 1024,
                maxBodyLength: 50 * 1024 * 1024
            }
        );

        if (!data?.encodedImageWithoutBackground) {
            throw new Error('Response tidak mengandung encodedImageWithoutBackground');
        }

        let b64 = data.encodedImageWithoutBackground;
        if (typeof b64 === 'string' && b64.startsWith('data:')) {
            b64 = b64.split(',')[1];
        }

        const pngBuffer = Buffer.from(b64, 'base64');
        if (pngBuffer.length < 100) throw new Error('Hasil remove background invalid / terlalu kecil');
        return pngBuffer;
    },

    tourl: async (buffer, mimetype = 'application/octet-stream') => uploadToUrl(buffer, mimetype)
};
