import { getArgs } from '../../src/util/index.js';
import { plugin } from '../../src/core/plugin.js';
import { MAX_MEDIA_BYTES } from '../../src/media/mediaLimit.js';
import { getDefaultZerochanClient } from '../../src/api/zerochan.js';

const DEFAULT_COUNT = 3;
const MAX_COUNT = 5;
const MAX_TAGS = 8;
const TOTAL_BUDGET_MS = 120000;
const SEND_TIMEOUT_MS = 60000;
const POOL_PAGES = 4;
const POOL_SIZE = 48;
const RECENT_KEEP = 40;
const RECENT_MAX_KEYS = 200;

const recentSent = new Map();

function recentKey(from, query) {
    return `${from}|${String(query).toLowerCase()}`;
}

function pickRandom(list, count, recent = []) {
    const seen = new Set(recent);
    let pool = list.filter((it) => !seen.has(it.id));
    if (pool.length < count) pool = list.slice();
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, count);
}

function remember(key, ids) {
    const list = [...(recentSent.get(key) || []), ...ids].slice(-RECENT_KEEP);
    recentSent.delete(key);
    recentSent.set(key, list);
    if (recentSent.size > RECENT_MAX_KEYS) recentSent.delete(recentSent.keys().next().value);
}

async function fetchPool(zc, query) {
    const page = 1 + Math.floor(Math.random() * POOL_PAGES);
    let result = await zc.searchFull({ query, page, limit: POOL_SIZE, enrich: false });
    if (!result.items?.length && page > 1) {
        result = await zc.searchFull({ query, page: 1, limit: POOL_SIZE, enrich: false });
    }
    return { items: (result.items || []).filter((it) => it?.id), matchedTag: result.matchedTag };
}

function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const USAGE = [
    '🎴 *Zerochan*',
    '',
    '• *.zc endfield* _(3 gambar acak)_',
    '• *.zc genshin impact -n 5* _(jumlah gambar, maks 5)_',
    '• *.zc raiden shogun -f* _(file resolusi asli sebagai dokumen, lebih lama)_',
    '• *.zc 4012345* _(ambil gambar dari ID)_',
].join('\n');

export function parseInput(input) {
    let text = String(input || '');
    let count = DEFAULT_COUNT;
    let asDocument = false;

    text = text.replace(/(?:^|\s)-n\s*=?\s*(\d+)(?=\s|$)/i, (_, n) => {
        count = Math.min(MAX_COUNT, Math.max(1, Number(n)));
        return ' ';
    });
    text = text.replace(/(?:^|\s)-(?:f|full|doc)(?=\s|$)/i, () => {
        asDocument = true;
        return ' ';
    });

    return { query: text.replace(/\s+/g, ' ').trim(), count, asDocument };
}

function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return '';
    return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

function buildCaption(item, index, query) {
    const dims = item.width && item.height ? `${item.width}×${item.height}` : '';
    const meta = [dims, formatSize(item.size)].filter(Boolean).join(' • ');

    if (index > 0) {
        return [`🎴 *#${item.id}*${meta ? ` • ${meta}` : ''}`, item.pageUrl].filter(Boolean).join('\n');
    }

    const title = query ? `Zerochan: "${query}"` : item.primary || `Zerochan #${item.id}`;
    const tags = (item.tags || []).slice(0, MAX_TAGS).join(', ');
    return [
        `🎴 *${title}*`,
        `🆔 ${item.id}${meta ? ` • ${meta}` : ''}`,
        tags ? `🏷️ ${tags}` : '',
        item.pageUrl,
    ].filter(Boolean).join('\n');
}

async function fetchImage(zc, source, asDocument) {
    let item = source;
    if (!item.full && !item.large) item = await zc.getImage(item.id);

    const quality = asDocument ? 'full' : 'large';
    const img = await zc.downloadImage(item, { quality, referer: item.pageUrl });
    return { item, img };
}

export default plugin('zerochan', 'zc')
    .in('download')
    .desc('Cari dan kirim gambar anime dari Zerochan')
    .prefixOnly()
    .cooldown(15)
    .ai({
        trigger: 'User asks to search or send anime images from Zerochan',
        examples: [
            'zerochan endfield',
            'zc genshin impact',
            'cariin gambar anime raiden shogun di zerochan',
        ],
        args: { query: 'Zerochan search keyword or image ID' },
    })
    .run(async (sock, {
        body,
        raw,
        from,
        reply,
        typing,
    }) => {
        const { query, count, asDocument } = parseInput(getArgs(body));
        if (!query) return reply(USAGE);

        await typing();
        await reply(`⏳ Mencari "${query}" di Zerochan...`);

        try {
            const zc = getDefaultZerochanClient();
            const byId = /^\d{3,}$/.test(query);

            let items;
            if (byId) {
                items = [await zc.getImage(query)];
            } else {
                const pool = await fetchPool(zc, query);
                items = pickRandom(pool.items, count, recentSent.get(recentKey(from, query)));
                if (items.length && pool.matchedTag) {                
                }
            }
            if (!items.length) throw new Error(`Tidak ada gambar untuk "${query}".`);

            let sent = 0;
            const sentIds = [];
            let lastError = null;
            const deadline = Date.now() + TOTAL_BUDGET_MS;

            for (let i = 0; i < items.length; i++) {
                if (Date.now() > deadline) {
                    lastError = lastError || new Error('Waktu habis, server Zerochan terlalu lambat.');
                    break;
                }
                try {
                    const { item, img } = await fetchImage(zc, items[i], asDocument);
                    const caption = buildCaption(item, i, byId ? '' : query);
                    const sendAsDocument = asDocument || /avif/i.test(img.mimetype) || img.size > MAX_MEDIA_BYTES;

                    const payload = sendAsDocument
                        ? { document: img.buffer, mimetype: img.mimetype, fileName: img.fileName, caption }
                        : { image: img.buffer, mimetype: img.mimetype, caption };

                    await withTimeout(sock.sendMessage(from, payload, { quoted: raw }), SEND_TIMEOUT_MS, 'Kirim gambar');
                    sent++;
                    sentIds.push(item.id);
                } catch (e) {
                    lastError = e;
                    console.error(`[zerochan] gagal kirim #${items[i]?.id}: ${e.message}`);
                }
            }

            if (!sent) throw lastError || new Error('Gagal mengirim gambar.');
            if (!byId) remember(recentKey(from, query), sentIds);
        } catch (e) {
            console.error(e);
            await reply(`❌ Gagal mengambil gambar Zerochan: ${e.message}`);
        }
    });
