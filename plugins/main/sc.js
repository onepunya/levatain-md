import { plugin } from '../../src/core/plugin.js';
import { config } from '../../src/config.js';
export default plugin('script', 'sc')
    .in('main')
    .desc('Bot source code / repo info')
    .prefixOnly()
    .signal('User asks to sc/script bot', ['sc', 'script'])
    .run(async (sock, { reply }) => {
        const txt = `*${config.bot.name} AI-First WhatsApp Bot (contributions welcome)*

    Open-source WhatsApp bot built on Baileys V7 (Node.js). Full downloader features, AI chat that auto-runs plugins with conversation memory, AI-powered image generation & editing, downloaders (TikTok, YouTube, Instagram, Facebook, Twitter/X, Threads), audio changer (bassboost, nightcore, 8D, reverse, etc.), sticker maker, background remover, image upscaler, and group management tools (tagall, warn, welcome/left).

    *Source code:* ${config.bot.repoUrl}

    *Community:*
    ${config.bot.communityUrl}

    Requires Node.js 20+`;
        await reply(txt);
    });
