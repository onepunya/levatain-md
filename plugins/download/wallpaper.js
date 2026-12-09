import { getArgs, sendAnyMedia } from '../../src/util/index.js';
import { plugin } from '../../src/core/plugin.js';

const USER_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';
const MAX_ITEMS = 3;
const DEFAULT_QUERY = 'anime';

export async function searchWallhaven(query) {
  const q = String(query || '').trim() || DEFAULT_QUERY;
  const url = `https://wallhaven.cc/api/v1/search?q=${encodeURIComponent(q)}&categories=010&purity=100`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const data = Array.isArray(json?.data) ? json.data : [];
  return data.map((item) => ({
    id: item.id,
    resolution: item.resolution,
    thumbUrl: item.thumbs?.large || item.thumbs?.original || '',
    hdUrl: item.path,
    pageUrl: item.url,
  }));
}

export async function downloadWallpaper(item) {
  const url = typeof item === 'string' ? item : item?.hdUrl;
  if (!url) throw new Error('Wallpaper URL not found');
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: 'https://wallhaven.cc/',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { buffer: Buffer.from(await res.arrayBuffer()), url };
}

export default plugin('wallpaper', 'wp', 'wallhaven')
  .in('download')
  .desc('Search and send HD wallpapers from Wallhaven')
  .ai({
    trigger: 'User asks to search or download HD wallpapers from Wallhaven',
    examples: [
      'wallpaper anime',
      'wp cyberpunk',
      'wallhaven landscape',
    ],
    args: { query: 'Wallpaper search keyword (default: anime)' },
  })
  .run(async (sock, {
    body,
    raw,
    from,
    reply,
    typing,
  }) => {
    const query = getArgs(body) || DEFAULT_QUERY;
    await typing();
    await reply(`⏳ Searching Wallhaven HD wallpapers for "${query}"...`);

    try {
      const results = await searchWallhaven(query);
      const items = results.filter((it) => it?.hdUrl).slice(0, MAX_ITEMS);
      if (!items.length) {
        throw new Error(`No wallpapers found for "${query}".`);
      }

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const caption = i === 0
          ? `🖼️ *Wallhaven HD: "${query}"* (${item.resolution || 'HD'})\n${item.pageUrl || item.hdUrl}`
          : `🖼️ *${item.resolution || 'HD'}* — ${item.pageUrl || item.hdUrl}`;

        await sendAnyMedia(sock, from, {
          url: item.hdUrl,
          type: 'image',
        }, {
          caption,
          quoted: raw,
        });
      }
    } catch (e) {
      console.error(e);
      await reply(`❌ Gagal mengambil wallpaper: ${e.message}`);
    }
  });