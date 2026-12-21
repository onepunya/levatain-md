import { plugin } from '../../src/core/plugin.js';
import { resolveTarget } from '../../src/core/identity.js';
import { saveDb } from '../../src/storage/db.js';
import { msg } from '../../src/wa/messages.js';
import { addWarn, removeWarn, pruneWarns, MAX_WARN, WARN_TTL_MS } from '../../src/groups/warn.js';

export default plugin('warn', 'unwarn', 'warnlist')
    .in('group')
    .desc('Group member warn system (auto-kick at 3 warns, warns expire after 7 days)')
    .showAllAliases()
    .adminOnly()
    .groupOnly()
    .signal('User asks to warn, give a warning, or check group warn list', [
        'warn @user spam',
        'unwarn @user',
        'warnlist'
    ])
    .run(async (sock, ctx) => {
        const { from, body, command, gdb, isBotAdmin, reply } = ctx;
        const grp = gdb.groups[from];
        if (!grp) return reply(msg('fail.group_data'));
        if (pruneWarns(grp)) await saveDb();

        if (command === 'warnlist') {
            const entries = Object.entries(grp.warns || {}).filter(([, c]) => c > 0);
            if (!entries.length) return reply(msg('done.no_warns'));
            const now = Date.now();
            const text = entries
                .map(([jid, count]) => {
                    const meta = grp.warnMeta?.[jid];
                    const days =
                        meta?.at && WARN_TTL_MS - (now - meta.at) > 0
                            ? Math.ceil((WARN_TTL_MS - (now - meta.at)) / 86_400_000)
                            : null;
                    const extra = [meta?.reason, days !== null ? `${days}d left` : ''].filter(Boolean).join(' · ');
                    return `• @${jid.split('@')[0]} — ${count}/${MAX_WARN}${extra ? ` (${extra})` : ''}`;
                })
                .join('\n');
            return reply(msg('warn.list', { text }), { mentions: entries.map(([jid]) => jid) });
        }

        const found = resolveTarget(ctx);
        if (!found) return reply(msg('need.tag_warn'));
        const { id: target, tag } = found;

        if (command === 'unwarn') {
            const left = removeWarn(grp, target);
            await saveDb();
            return reply(msg('warn.reduced', { tag, n: left, max: MAX_WARN }), { mentions: [target] });
        }

        const reason = body
            .split(/\s+/)
            .slice(1)
            .filter(token => !token.startsWith('@'))
            .join(' ')
            .trim();
        await addWarn(sock, { from, grp, target, by: ctx.primaryId, reason, isBotAdmin });
        await saveDb();
    });
