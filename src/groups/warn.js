import { kick } from '../wa/group.js';
import { msg } from '../wa/messages.js';

export const MAX_WARN = 3;
export const WARN_TTL_MS = 7 * 24 * 60 * 60_000;

const tagOf = jid => `@${String(jid).split('@')[0].split(':')[0]}`;

export function pruneWarns(grp, now = Date.now()) {
    if (!grp.warnMeta) grp.warnMeta = {};
    let changed = false;
    for (const [jid, meta] of Object.entries(grp.warnMeta)) {
        if (now - (meta?.at || 0) > WARN_TTL_MS) {
            delete grp.warnMeta[jid];
            if (grp.warns) delete grp.warns[jid];
            changed = true;
        }
    }
    return changed;
}

export async function addWarn(sock, { from, grp, target, by = null, reason = '', isBotAdmin = false }) {
    pruneWarns(grp);
    if (!grp.warns) grp.warns = {};
    if (!grp.warnMeta) grp.warnMeta = {};

    const count = (grp.warns[target] || 0) + 1;

    if (count >= MAX_WARN) {
        delete grp.warns[target];
        delete grp.warnMeta[target];
        if (isBotAdmin) {
            await sock.sendMessage(from, {
                text: msg('done.warn_kick', { tag: tagOf(target), max: MAX_WARN }),
                mentions: [target]
            });
            await kick(sock, from, target).catch(() => {});
            return { count: MAX_WARN, kicked: true };
        }
        await sock.sendMessage(from, {
            text: msg('warn.kick_fail', { tag: tagOf(target), max: MAX_WARN }),
            mentions: [target]
        });
        return { count: 0, kicked: false };
    }

    grp.warns[target] = count;
    grp.warnMeta[target] = { by, at: Date.now(), reason };
    const base = msg('warn.hit', { tag: tagOf(target), n: count, max: MAX_WARN });
    await sock.sendMessage(from, {
        text: reason ? `${base}\n📝 ${reason}` : base,
        mentions: [target]
    });
    return { count, kicked: false };
}

export function removeWarn(grp, target) {
    pruneWarns(grp);
    if (!grp.warns) grp.warns = {};
    const count = Math.max(0, (grp.warns[target] || 0) - 1);
    if (count) {
        grp.warns[target] = count;
    } else {
        delete grp.warns[target];
        if (grp.warnMeta) delete grp.warnMeta[target];
    }
    return count;
}
