import { config } from '../config.js';

const words = config.bot.triggers.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '(?!)';
const TRIGGER_WORDS = new RegExp(`\\b(${words})\\b`, 'i');
const TRIGGER_WORDS_G = new RegExp(TRIGGER_WORDS.source, 'gi');

const COOLDOWN_MS = 3000;
const cooldowns = new Map();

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
    const last = cooldowns.get(userId) || 0;
    if (Date.now() - last < COOLDOWN_MS) return true;
    cooldowns.set(userId, Date.now());
    return false;
}
