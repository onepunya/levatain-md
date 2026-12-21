import { logger } from '../util/index.js';
import { jidNumber } from '../wa/jid.js';
import { getCachedMessage } from '../wa/msgCache.js';
import { loadDb, saveDb } from '../storage/db.js';

const REVOKE_TTL_MS = 3 * 60_000;
const MAX_HANDLED_REVOKES = 5000;
const MAX_KNOWN_GROUPS = 1000;
const handledRevokes = new Map();

const tag = jid => `@${jidNumber(jid)}`;

function claimRevoke(id) {
    const now = Date.now();
    if (handledRevokes.size >= MAX_HANDLED_REVOKES) {
        for (const [key, time] of handledRevokes) {
            if (now - time > REVOKE_TTL_MS) handledRevokes.delete(key);
        }
        while (handledRevokes.size >= MAX_HANDLED_REVOKES) {
            handledRevokes.delete(handledRevokes.keys().next().value);
        }
    }
    if (handledRevokes.has(id) && now - handledRevokes.get(id) < REVOKE_TTL_MS) return false;
    handledRevokes.set(id, now);
    return true;
}

export function ignoreRevoke(key) {
    if (key?.id) claimRevoke(`${key.remoteJid}:${key.id}`);
}

async function resendDeleted(sock, key, actorJid) {
    const from = key?.remoteJid || '';
    if (!from.endsWith('@g.us') || !key?.id) return false;

    const db = await loadDb();
    const grp = db.groups?.[from];
    if (!grp?.antidelete) return false;

    const cached = getCachedMessage(key);
    const sender = key.participant || actorJid;
    await sock.sendMessage(from, {
        text: `🕵️ Deleted message${sender ? ` from ${tag(sender)}` : ''} recovered:`,
        mentions: sender ? [sender] : undefined
    });
    if (cached) await sock.sendMessage(from, { forward: { key, message: cached } });
    return true;
}

export async function handleMessageRevoke(sock, m) {
    const protocol = m?.message?.protocolMessage;
    if (!protocol?.key) return false;
    if (protocol.type !== undefined && protocol.type !== 0 && protocol.type !== 'REVOKE') return false;

    const key = {
        ...protocol.key,
        remoteJid: protocol.key.remoteJid || m.key.remoteJid,
        participant: protocol.key.participant || protocol.participant || m.key.participant
    };
    const id = `${key.remoteJid}:${key.id}`;
    if (!claimRevoke(id)) return true;

    try {
        await resendDeleted(sock, key, m.key.participant);
    } catch (e) {
        logger.warn(`[antidelete] ${e.message}`);
    }
    return true;
}

export async function handleMessagesUpdate(sock, updates = []) {
    for (const item of updates || []) {
        const update = item?.update || {};
        const key = item?.key;
        if (!key?.remoteJid?.endsWith('@g.us') || !key.id) continue;

        const isRevoke =
            update.message === null && (update.messageStubType === 'REVOKE' || update.messageStubType === 1);
        if (!isRevoke || key.fromMe || update.key?.fromMe) continue;

        const id = `${key.remoteJid}:${key.id}`;
        if (!claimRevoke(id)) continue;
        try {
            await resendDeleted(sock, key);
        } catch (e) {
            logger.warn(`[antidelete] ${e.message}`);
        }
    }
}

export async function handleCall(sock, calls = []) {
    for (const call of calls || []) {
        if (call?.status !== 'offer') continue;
        const from = call.from || '';
        if (!from.endsWith('@g.us')) continue;

        try {
            const db = await loadDb();
            const grp = db.groups?.[from];
            if (!grp?.anticall) continue;

            await sock.rejectCall(call.id, from);
            const caller = call.participant || from;
            await sock.sendMessage(from, {
                text: `📵 Calls are disabled in this group. Call from ${tag(caller)} rejected.`,
                mentions: [caller]
            });
        } catch (e) {
            logger.warn(`[anticall] ${e.message}`);
        }
    }
}

export async function handleContactsUpdate(updates = []) {
    if (!updates?.length) return;
    const db = await loadDb();
    let changed = false;

    for (const update of updates) {
        const name = update?.notify || update?.name || update?.verifiedName;
        if (!name || !update?.id) continue;
        const num = jidNumber(update.id);
        if (!num) continue;

        for (const [userId, user] of Object.entries(db.users || {})) {
            const ids = [userId, user.jid, user.lid].filter(Boolean).map(jidNumber);
            if (!ids.includes(num)) continue;
            if (user.name !== name) {
                user.name = name;
                changed = true;
            }
            break;
        }
    }

    if (changed) await saveDb();
}

export async function handleGroupsUpsert(sock, groups = []) {
    const db = await loadDb();
    if (!Array.isArray(db.settings.knownGroups)) db.settings.knownGroups = [];
    const known = db.settings.knownGroups;
    let changed = false;

    for (const group of groups || []) {
        if (!group?.id?.endsWith('@g.us')) continue;
        if (known.includes(group.id)) continue;

        known.push(group.id);
        if (known.length > MAX_KNOWN_GROUPS) known.shift();
        changed = true;

        if (db.groups?.[group.id] || !global.owner) continue;
        const ownerJid = global.owner.includes('@') ? global.owner : `${global.owner}@s.whatsapp.net`;
        await sock
            .sendMessage(ownerJid, {
                text: `🤖 Bot joined a new group: *${group.subject || 'Unknown'}*\nID: ${group.id}`
            })
            .catch(() => {});
    }

    if (changed) await saveDb();
}
