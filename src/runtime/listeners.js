import { logger } from '../util/index.js';
import { extractBody, detectDevice, setGroupMetaCache, cacheMessage } from '../wa/index.js';
import { handler, participantsUpdate } from '../core/handler.js';
import { handleCaptchaAnswer, startCaptchaSweep } from '../groups/groupEvents.js';
import {
    handleCall,
    handleContactsUpdate,
    handleGroupsUpsert,
    handleMessageRevoke,
    handleMessagesUpdate
} from './events.js';

const seenIds = new Map();
const SEEN_TTL = 120_000;
const MAX_SEEN_IDS = 5000;
const MAX_ACTIVE_HANDLERS = 5;
const MAX_QUEUED_HANDLERS = 250;
const chatQueues = new Map();
const readyChats = [];
let activeChats = 0;
let queuedHandlers = 0;
let lastQueueWarning = 0;

function drainHandlerQueue() {
    while (activeChats < MAX_ACTIVE_HANDLERS && readyChats.length) {
        const chatId = readyChats.shift();
        const state = chatQueues.get(chatId);
        if (!state || state.active || !state.jobs.length) continue;
        state.queued = false;
        state.active = true;
        activeChats++;

        void (async () => {
            while (state.jobs.length) {
                const job = state.jobs.shift();
                queuedHandlers--;
                try {
                    await job();
                } catch (e) {
                    logger.error(`[upsert] ${e.message}`);
                }
            }
        })().finally(() => {
            state.active = false;
            activeChats--;
            if (state.jobs.length && !state.queued) {
                state.queued = true;
                readyChats.push(chatId);
            } else if (!state.jobs.length && chatQueues.get(chatId) === state) {
                chatQueues.delete(chatId);
            }
            drainHandlerQueue();
        });
    }
}

function enqueueHandler(chatId, job) {
    if (queuedHandlers >= MAX_QUEUED_HANDLERS) {
        if (Date.now() - lastQueueWarning > 30_000) {
            lastQueueWarning = Date.now();
            logger.warn(`Message queue penuh (${MAX_QUEUED_HANDLERS}); pesan baru sementara dilewati.`);
        }
        return false;
    }

    const key = String(chatId || 'unknown');
    let state = chatQueues.get(key);
    if (!state) {
        state = { jobs: [], active: false, queued: false };
        chatQueues.set(key, state);
    }
    state.jobs.push(job);
    queuedHandlers++;
    if (!state.active && !state.queued) {
        state.queued = true;
        readyChats.push(key);
    }
    drainHandlerQueue();
    return true;
}

function isDuplicate(m) {
    const id = `${m.key?.remoteJid}:${m.key?.id}`;
    const now = Date.now();
    if (seenIds.size >= MAX_SEEN_IDS) {
        for (const [k, t] of seenIds) if (now - t > SEEN_TTL) seenIds.delete(k);
        while (seenIds.size >= MAX_SEEN_IDS) seenIds.delete(seenIds.keys().next().value);
    }
    if (seenIds.has(id) && now - seenIds.get(id) < SEEN_TTL) return true;
    seenIds.set(id, now);
    return false;
}

const MAX_MSG_AGE_S = 60;

async function onMessages(sock, { messages, type }) {
    if (type !== 'notify') return;
    for (const m of messages) {
        try {
            if (!m?.message) continue;
            const ts = Number(m.messageTimestamp?.low ?? m.messageTimestamp ?? 0);
            if (ts && Date.now() / 1000 - ts > MAX_MSG_AGE_S) continue;
            if (m.key?.id && isDuplicate(m)) continue;
            cacheMessage(m);
            if (m.key.fromMe) continue;
            if (await handleMessageRevoke(sock, m)) continue;

            const body = extractBody(m);
            if (await handleCaptchaAnswer(sock, m, body)) continue;

            enqueueHandler(m.key.remoteJid, () =>
                handler(sock, {
                    from: m.key.remoteJid,
                    body,
                    sender: { id: m.key.participant || m.key.remoteJid },
                    pushname: m.pushName || 'User',
                    isGroup: m.key.remoteJid.endsWith('@g.us'),
                    raw: m,
                    device: detectDevice(m)
                })
            );
        } catch (e) {
            logger.error(`[upsert] ${e.message}`);
        }
    }
}

async function refreshGroupCache(sock, updates) {
    for (const { id } of updates) {
        if (!id) continue;
        try {
            setGroupMetaCache(id, await sock.groupMetadata(id));
        } catch (e) {
            logger.debug(`[groups.update] failed to refresh cache ${id}: ${e.message}`);
        }
    }
}

export function bindSocketEvents(sock, { saveCreds, onOpen, onClose }) {
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
        if (connection === 'close') await onClose(lastDisconnect);
        else if (connection === 'open') await onOpen(sock);
    });

    sock.ev.on('messages.upsert', u => onMessages(sock, u));

    sock.ev.on('group-participants.update', async event => {
        try {
            await participantsUpdate(sock, event);
        } catch (e) {
            logger.error(`[participants] ${e.message}`);
        }
    });

    sock.ev.on('messages.update', updates => {
        handleMessagesUpdate(sock, updates).catch(e => logger.error(`[messages.update] ${e.message}`));
    });

    sock.ev.on('call', calls => {
        handleCall(sock, calls).catch(e => logger.error(`[call] ${e.message}`));
    });

    sock.ev.on('contacts.update', updates => {
        handleContactsUpdate(updates).catch(e => logger.debug(`[contacts.update] ${e.message}`));
    });

    sock.ev.on('groups.update', updates => refreshGroupCache(sock, updates));

    sock.ev.on('groups.upsert', groups => {
        handleGroupsUpsert(sock, groups).catch(e => logger.error(`[groups.upsert] ${e.message}`));
    });

    startCaptchaSweep(sock);
}
