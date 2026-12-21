import {
    makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    Browsers
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { config } from '../config.js';
import { logger } from '../util/index.js';
import { readGroupMetaCache, getCachedMessage } from '../wa/index.js';
import { initDb } from '../storage/db.js';
import { loadPlugins, plugins } from '../core/loader.js';
import { bindSocketEvents } from './listeners.js';
import { startScheduler } from './scheduler.js';

const FALLBACK_WA_VERSION = [2, 3000, 1015901307];
const MAX_FAST_RETRIES = 5;
const silentLogger = pino({ level: 'silent' });

let retryCount = 0;
let booted = false;

async function resolveWaVersion() {
    try {
        return (await fetchLatestBaileysVersion()).version;
    } catch {
        return FALLBACK_WA_VERSION;
    }
}

function requestPairing(sock, phone) {
    if (sock.authState.creds.registered) return;
    setTimeout(async () => {
        if (sock.authState.creds.registered) return;
        try {
            const code = String(await sock.requestPairingCode(phone));
            const groupSize = config.pairingCodeGroupSize;
            const groups = code.replace(/\s+/g, '').match(new RegExp(`.{1,${groupSize}}`, 'g')) || [code];
            logger.pairing(groups.join(config.pairingCodeSeparator), config.pairingCodeLabel);
            logger.info('WhatsApp → Perangkat tertaut → Tautkan dengan nomor telepon → masukkan kode di atas');
        } catch (e) {
            logger.error(`Pairing gagal: ${e.message}`);
        }
    }, config.pairingCodeDelayMs);
}

async function resolveOwnerLid(sock) {
    if (global.ownerLid) {
        logger.info('Owner LID manual override is active.');
        return;
    }

    try {
        const ownerJid = global.owner.includes('@') ? global.owner : `${global.owner}@s.whatsapp.net`;
        const lid = await sock.signalRepository?.lidMapping?.getLIDForPN?.(ownerJid);

        if (!lid) {
            logger.warn(
                'Owner LID belum tersedia dari mapping WhatsApp. Pastikan OWNER_NUMBER benar; log identitas disamarkan untuk keamanan.'
            );
            return;
        }

        global.ownerLid = `${lid.split(':')[0].replace(/@.+/, '')}@lid`;
        logger.success('Owner LID berhasil dideteksi otomatis.');
    } catch (e) {
        logger.warn(`Failed to auto-resolve owner LID: ${e.message}`);
    }
}

function reconnectPlan(code) {
    if (code === DisconnectReason.badSession) {
        return { delay: 3000, note: 'Bad session terdeteksi, reconnect biasa tanpa hapus sesi...' };
    }
    if (code === DisconnectReason.restartRequired) {
        return { delay: 1000, note: 'Restart diperlukan (normal setelah pairing), reconnecting...' };
    }

    retryCount++;
    if (retryCount > MAX_FAST_RETRIES) {
        return {
            delay: 5000,
            warn: `Failed to connect ${retryCount}x in a row (code: ${code}), continuing with plain reconnect without deleting the session...`
        };
    }

    const delay = Math.min(retryCount * 3000, 15_000);
    return { delay, warn: `Reconnect ke-${retryCount} dalam ${delay / 1000}s...` };
}

async function onConnectionClose(lastDisconnect) {
    global.botConnected = false;
    const code = lastDisconnect?.error?.output?.statusCode;
    logger.error(`Connection closed — code: ${code}`);

    if (code === DisconnectReason.loggedOut || code === 401) {
        logger.error('Session logout! Hapus folder session/ lalu restart.');
        return;
    }

    const { delay, note, warn } = reconnectPlan(code);
    if (note) logger.info(note);
    if (warn) logger.warn(warn);
    setTimeout(start, delay);
}

async function onConnectionOpen(sock) {
    retryCount = 0;
    global.botConnected = true;
    logger.success('✅ Bot connected!');

    if (!booted) {
        await initDb();
        await loadPlugins();
        startScheduler();
        booted = true;
    }
    await resolveOwnerLid(sock);

    logger.info(`${plugins.size} commands | Owner: ${global.owner || '(not set)'}`);
}

export async function start() {
    const phone = config.pairingNumber;
    const { state, saveCreds } = await useMultiFileAuthState('session');
    const version = await resolveWaVersion();

    logger.info(`WA v${version.join('.')} | Nomor: ${'•'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`);

    const sock = makeWASocket({
        version,
        logger: silentLogger,
        printQRInTerminal: false,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, silentLogger)
        },
        browser: Browsers.ubuntu('Chrome'),
        connectTimeoutMs: 60_000,
        keepAliveIntervalMs: 30_000,
        syncFullHistory: false,
        markOnlineOnConnect: false,
        cachedGroupMetadata: async jid => readGroupMetaCache(jid),
        getMessage: async key => getCachedMessage(key)
    });

    global.sock = sock;
    requestPairing(sock, phone);

    bindSocketEvents(sock, { saveCreds, onOpen: onConnectionOpen, onClose: onConnectionClose });
}
