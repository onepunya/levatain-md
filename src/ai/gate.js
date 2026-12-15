import { config } from '../config.js';

const words = config.bot.triggers.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '(?!)';
const TRIGGER_WORDS = new RegExp(`\\b(${words})\\b`, 'i');
const TRIGGER_WORDS_G = new RegExp(TRIGGER_WORDS.source, 'gi');

const COOLDOWN_MS = 3000;
const MAX_COOLDOWNS = 5000;
const COOLDOWN_TTL = 10 * 60_000;
const cooldowns = new Map();

function pruneCooldowns(now = Date.now()) {
    if (cooldowns.size < MAX_COOLDOWNS) return;
    for (const [id, time] of cooldowns) if (now - time > COOLDOWN_TTL) cooldowns.delete(id);
    while (cooldowns.size >= MAX_COOLDOWNS) cooldowns.delete(cooldowns.keys().next().value);
}

export function shouldHandleAI(body, ctx) {
    const { isGroup, isMentioned, isQuotedFromBot } = ctx;

    if (!isGroup) return true;

    if (TRIGGER_WORDS.test(body.trim())) return true;
    if (isMentioned) return true;
    if (isQuotedFromBot) return true;

    return false;
}

export function cleanTrigger(body, botNums = []) {
    let text = String(body || '');
    for (const num of botNums) text = text.split(`@${num}`).join(' ');
    return text.replace(TRIGGER_WORDS_G, '').replace(/\s+/g, ' ').trim();
}

export function isOnCooldown(userId) {
    pruneCooldowns();
    const last = cooldowns.get(userId) || 0;
    if (Date.now() - last < COOLDOWN_MS) return true;
    cooldowns.set(userId, Date.now());
    return false;
}
