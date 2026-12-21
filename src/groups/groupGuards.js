import { formatDurationWords } from '../util/index.js';
import { kick } from '../wa/index.js';
import { addWarn } from './warn.js';
import { ignoreRevoke } from '../runtime/events.js';

const INVITE_LINK = /chat\.whatsapp\.com\/(?:invite\/)?[0-9A-Za-z]{20,24}/i;
const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"']+|(?:^|\s)(?:t\.me|wa\.me|chat\.whatsapp\.com)\/[^\s<>"']+/gi;
const AFK_COMMAND = /^\S?afk(\s|$)/i;

const SPAM_WINDOW_MS = 5000;
const SPAM_MAX_MESSAGES = 5;
const TAGALL_MIN_MENTIONS = 5;
const MAX_SPAM_BUCKETS = 2000;

const DEFAULT_BADWORDS = [
    'anjing',
    'anjir',
    'ajg',
    'asu',
    'babi',
    'bajingan',
    'bangke',
    'bangsat',
    'bego',
    'brengsek',
    'goblok',
    'jembut',
    'kampret',
    'keparat',
    'kontol',
    'memek',
    'ngewe',
    'ngentot',
    'pepek',
    'puki',
    'tai',
    'tolol',
    'asshole',
    'bastard',
    'bitch',
    'cunt',
    'faggot',
    'fuck',
    'fucking',
    'nigga',
    'niggas',
    'retard',
    'shit',
    'slut',
    'whore'
];

const AUTODL_RULES = [
    { command: 'instagram', pattern: /https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/[^\s]+/i },
    { command: 'tiktok', pattern: /https?:\/\/(?:[\w-]+\.)?tiktok\.com\/[^\s]+/i },
    { command: 'threads', pattern: /https?:\/\/(?:www\.)?(?:threads\.net|threads\.com)\/[^\s]+/i },
    { command: 'twitter', pattern: /https?:\/\/(?:www\.|mobile\.)?(?:twitter\.com|x\.com)\/[^\s]+/i },
    {
        command: 'facebook',
        pattern: /https?:\/\/(?:www\.|m\.|web\.)?(?:facebook\.com|fb\.watch|fb\.com)\/[^\s]+/i
    },
    {
        command: 'ytmp4',
        pattern: /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/)[^\s]+|youtu\.be\/[^\s]+)/i
    },
    { command: 'snackvideo', pattern: /https?:\/\/(?:www\.)?(?:snackvideo\.com|sck\.io)\/[^\s]+/i },
    {
        command: 'pinterest',
        pattern: /https?:\/\/(?:www\.)?pinterest\.[a-z.]+\/[^\s]+|https?:\/\/pin\.it\/[^\s]+/i
    }
];

const spamBuckets = new Map();

const numberOf = jid => String(jid).split('@')[0].split(':')[0];
const tag = jid => `@${numberOf(jid)}`;

function extractUrls(body = '') {
    return (body.match(URL_PATTERN) || []).map(url => url.trim().replace(/[),.;!?]+$/, '')).filter(Boolean);
}

function isWhitelisted(url, whitelist = []) {
    try {
        const host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
        return whitelist.some(entry => {
            const domain = String(entry)
                .toLowerCase()
                .replace(/^https?:\/\//, '')
                .replace(/^www\./, '')
                .replace(/\/.*$/, '');
            return Boolean(domain) && (host === domain || host.endsWith(`.${domain}`));
        });
    } catch {
        return false;
    }
}

async function deleteIfAdmin(sock, from, raw, isBotAdmin) {
    if (!isBotAdmin || !raw?.key) return false;
    try {
        ignoreRevoke(raw.key);
        await sock.sendMessage(from, { delete: raw.key });
        return true;
    } catch {
        return false;
    }
}

function normalizeWords(text = '') {
    return String(text)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
}

export function detectAutoDownload(body = '') {
    for (const { command, pattern } of AUTODL_RULES) {
        const match = body.match(pattern);
        if (match) return { command, url: match[0].replace(/[),.;!?]+$/, '') };
    }
    return null;
}

export function isBlacklisted(jid, grp) {
    const num = numberOf(jid).replace(/\D/g, '');
    if (!num) return false;
    return (grp.blacklist || []).some(entry => String(entry).replace(/\D/g, '') === num);
}

export function findBadWord(body, extra = []) {
    const tokens = new Set(normalizeWords(body));
    if (!tokens.size) return null;
    const normalizedText = [...tokens].join(' ');
    const words = [...DEFAULT_BADWORDS, ...extra];
    for (const word of words) {
        const parts = normalizeWords(word);
        if (!parts.length) continue;
        if (parts.length === 1 ? tokens.has(parts[0]) : normalizedText.includes(parts.join(' '))) {
            return parts.join(' ');
        }
    }
    return null;
}

export async function enforceAntilink(sock, { from, raw, body, primaryId, grp, isBotAdmin }) {
    const urls = extractUrls(body);
    if (!urls.length) return false;
    const blocked = urls.filter(url => !isWhitelisted(url, grp.antilinkWhitelist || []));
    if (!blocked.length) return false;

    const invite = blocked.some(url => INVITE_LINK.test(url));
    const mode = grp.antilinkMode || 'kick';
    const reason = invite ? 'Group invite link' : 'Link';

    await deleteIfAdmin(sock, from, raw, isBotAdmin);

    if (mode === 'delete') {
        await sock.sendMessage(from, {
            text: `🚫 Link from ${tag(primaryId)} removed.`,
            mentions: [primaryId]
        });
        return true;
    }

    if (mode === 'warn' || !isBotAdmin) {
        await addWarn(sock, { from, grp, target: primaryId, reason, isBotAdmin });
        return true;
    }

    await sock.sendMessage(from, {
        text: `🚫 ${invite ? 'Group link' : 'Link'} detected. ${tag(primaryId)} removed.`,
        mentions: [primaryId]
    });
    await kick(sock, from, primaryId).catch(() => {});
    return true;
}

export async function enforceSpam(sock, { from, raw, primaryId, grp, isBotAdmin }) {
    const key = `${from}:${primaryId}`;
    const now = Date.now();
    const times = (spamBuckets.get(key) || []).filter(t => now - t < SPAM_WINDOW_MS);
    times.push(now);
    spamBuckets.delete(key);
    spamBuckets.set(key, times);

    if (spamBuckets.size > MAX_SPAM_BUCKETS) {
        for (const [bucketKey, stamps] of spamBuckets) {
            if (!stamps.some(t => now - t < SPAM_WINDOW_MS)) spamBuckets.delete(bucketKey);
            if (spamBuckets.size <= MAX_SPAM_BUCKETS) break;
        }
        while (spamBuckets.size > MAX_SPAM_BUCKETS) spamBuckets.delete(spamBuckets.keys().next().value);
    }

    if (times.length < SPAM_MAX_MESSAGES) return false;

    spamBuckets.delete(key);
    await deleteIfAdmin(sock, from, raw, isBotAdmin);
    await addWarn(sock, { from, grp, target: primaryId, reason: 'Spam / flood', isBotAdmin });
    return true;
}

export async function enforceTagAll(sock, { from, raw, primaryId, grp, mentionedJid = [], waMsg, isBotAdmin }) {
    const unique = new Set(mentionedJid.map(jid => numberOf(jid)).filter(Boolean));
    const massTag = unique.size >= TAGALL_MIN_MENTIONS;
    const statusMention = Boolean(waMsg?.groupStatusMentionMessage);
    if (!massTag && !statusMention) return false;

    await deleteIfAdmin(sock, from, raw, isBotAdmin);
    await addWarn(sock, {
        from,
        grp,
        target: primaryId,
        reason: statusMention ? 'Status mention' : 'Mass tagging',
        isBotAdmin
    });
    return true;
}

export async function enforceToxic(sock, { from, raw, body, primaryId, grp, isBotAdmin }) {
    const word = findBadWord(body, grp.badwords || []);
    if (!word) return false;

    await deleteIfAdmin(sock, from, raw, isBotAdmin);
    await addWarn(sock, { from, grp, target: primaryId, reason: `Toxic language: ${word}`, isBotAdmin });
    return true;
}

export async function enforceForward(sock, { from, raw, primaryId, ctx, isBotAdmin }) {
    if (!isBotAdmin || !ctx) return false;
    if (!(Number(ctx.forwardingScore) > 0 || ctx.isForwarded)) return false;

    if (!(await deleteIfAdmin(sock, from, raw, isBotAdmin))) return false;
    await sock.sendMessage(from, {
        text: `📵 Forwarded message from ${tag(primaryId)} removed.`,
        mentions: [primaryId]
    });
    return true;
}

export async function enforceMedia(sock, { from, raw, primaryId, isMedia, isBotAdmin }) {
    if (!isBotAdmin || !isMedia) return false;

    if (!(await deleteIfAdmin(sock, from, raw, isBotAdmin))) return false;
    await sock.sendMessage(from, {
        text: `🖼️ Media from ${tag(primaryId)} removed (media is restricted to admins).`,
        mentions: [primaryId]
    });
    return true;
}

export async function processAfk(sock, { from, grp, body, primaryId, mentionedJid, quotedSender }) {
    const afk = grp.afk || {};

    if (afk[primaryId] && !AFK_COMMAND.test(body.trim())) {
        const { since } = afk[primaryId];
        delete afk[primaryId];
        await sock.sendMessage(from, {
            text: `👋 ${tag(primaryId)} is back! (AFK for ${formatDurationWords(Date.now() - since)})`,
            mentions: [primaryId]
        });
    }

    const afkIds = Object.keys(afk);
    const targets = new Set();
    for (const jid of [...mentionedJid, quotedSender].filter(Boolean)) {
        const found = afkIds.find(id => numberOf(id) === numberOf(jid));
        if (found) targets.add(found);
    }

    for (const target of targets) {
        const { reason, since } = afk[target];
        await sock.sendMessage(from, {
            text: `💤 ${tag(target)} is AFK${reason ? `: ${reason}` : ''} (${formatDurationWords(Date.now() - since)} ago)`,
            mentions: [target]
        });
    }
}
