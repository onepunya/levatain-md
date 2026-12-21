import { readFile } from 'fs/promises';
import { plugin } from '../../src/core/plugin.js';
import { config } from '../../src/config.js';
export default plugin('script', 'sc', 'infobot', 'about')
    .in('main')
    .desc('Bot source code / repo info')
    .prefixOnly()
    .signal('User asks for the bot script, source code, or about the bot', ['sc', 'script', 'infobot', 'about'])
    .run(async (sock, { reply }) => {
        const txt = `*${config.bot.name} AI-First WhatsApp Bot (contributions welcome)*
        
> adalah WhatsApp Bot AI-First, Open Source, berbasis Baileys Node.js Bedanya sama bot lain, bot ini besar dan gratis gak perlu uang sepeserpun langsung jalan. Dilengkapi 167 command, Docker & VPS Ready, Dashboard Admin, dan fitur lainya. Coba aja sendiri

 Coba: ketik _.menu_ ke ${config.bot.communityUrl}

    *🔗 Source code:* ${config.bot.repoUrl}
    
    *Community:*
    ${config.bot.communityUrl}
    🌐 http://onepunya.my.id

    Requires Node.js 20+`;
        const image = await readFile(new URL('../../assets/sc.jpg', import.meta.url)).catch(() => null);
        await reply(image ? { image, caption: txt } : txt);
    });
