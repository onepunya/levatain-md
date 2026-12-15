const MAX_GROUPS = 300;
const GROUP_META_TTL = 5 * 60_000;
const groupMetaCache = new Map();

function setCache(groupId, data) {
    groupMetaCache.delete(groupId);
    groupMetaCache.set(groupId, { data, time: Date.now() });
    while (groupMetaCache.size > MAX_GROUPS) groupMetaCache.delete(groupMetaCache.keys().next().value);
}

export async function getGroupMeta(sock, groupId) {
    const cached = groupMetaCache.get(groupId);
    if (cached && Date.now() - cached.time < GROUP_META_TTL) return cached.data;
    try {
        const data = await sock.groupMetadata(groupId);
        setCache(groupId, data);
        return data;
    } catch {
        return cached?.data || null;
    }
}

export function readGroupMetaCache(groupId) {
    const cached = groupMetaCache.get(groupId);
    if (!cached) return undefined;
    if (Date.now() - cached.time >= GROUP_META_TTL) {
        groupMetaCache.delete(groupId);
        return undefined;
    }
    return cached.data;
}

export function setGroupMetaCache(groupId, data) {
    if (!groupId || !data) return;
    setCache(groupId, data);
}

export function bustGroupMetaCache(groupId) {
    groupMetaCache.delete(groupId);
}
