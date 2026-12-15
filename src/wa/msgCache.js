const MAX_ENTRIES = 2000;
const MESSAGE_TTL = 20 * 60_000;
const store = new Map();

const cacheKey = (key = {}) => `${key.remoteJid || ''}:${key.id || ''}`;

function prune(now = Date.now()) {
    for (const [key, entry] of store) {
        if (now - entry.time > MESSAGE_TTL) store.delete(key);
    }
    while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value);
}

export function cacheMessage(message) {
    if (!message?.key?.id || !message?.message) return;
    const key = cacheKey(message.key);
    store.delete(key);
    store.set(key, { message: message.message, time: Date.now() });
    if (store.size > MAX_ENTRIES) prune();
}

export const getCachedMessage = (key) => {
    const id = cacheKey(key);
    const entry = store.get(id);
    if (!entry) return undefined;
    if (Date.now() - entry.time > MESSAGE_TTL) {
        store.delete(id);
        return undefined;
    }
    return entry.message;
};
