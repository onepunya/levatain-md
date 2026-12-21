import { plugin } from '../../src/core/plugin.js';
import { getLimitInfo, buildLimitCard } from '../../src/limits/limit.js';
import { config } from '../../src/config.js';
import { PLANS } from '../../src/limits/limit.js';

export default plugin('plan', 'harga')
    .in('limit')
    .desc('View limit packages & how to buy')
    .prefixOnly()
    .signal('User asks about limit plans prices or how to buy premium', ['.plan', '.harga'])
    .run(async (sock, { primaryId, gdb, pushname, reply }) => {
        const user = gdb.users[primaryId];
        const info = user ? getLimitInfo(user) : null;
        const ownerNum = (config.owner.number || '').replace(/\D/g, '');
        const waLink = ownerNum ? `https://wa.me/${ownerNum}` : 'owner';

        const text = [
            `💎 *${config.bot.persona} Limit Packages*`,
            ``,
            ...Object.entries(PLANS).map(([key, p]) =>
                [
                    `• *${p.label}*${p.days ? ` · ${p.days} days` : ''}${key === 'registered' ? ' (.register user age province)' : ''}`,
                    `  Limit *${p.max}%* · resets every ${config.limits.resetHours} hours`,
                    `  Price: ${p.price ? `*Rp ${p.price.toLocaleString('id-ID')}*` : 'free'}`
                ].join('\n')
            ),
            ``,
            `📌 *How to buy*`,
            `1. Transfer the package price`,
            `2. Screenshot the payment proof`,
            `3. Chat owner: ${waLink}`,
            `4. Send proof + your WA number + package name`,
            `5. Owner will activate your plan`,
            ``,
            info ? buildLimitCard(info, user?.name || pushname || 'User') : '',
            ``,
            `_Limit resets automatically every ${config.limits.resetHours} hours, even if the bot restarts._`
        ]
            .filter(Boolean)
            .join('\n');

        await reply(text);
    });
