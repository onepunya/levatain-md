import { logger, randomInt } from '../util/index.js';
import { bustGroupMetaCache, kick } from '../wa/index.js';
import { loadDb, saveDb } from '../storage/db.js';
import { isBlacklisted } from './groupGuards.js';

const CAPTCHA_TIMEOUT = 120_000;
const CAPTCHA_SWEEP_MS = 30_000;
const captchaTimers = new Map();
let sweepTimer = null;

const phoneOf = jid => String(jid).split('@')[0].split(':')[0];

function clearCaptchaTimer(userJid) {
    const timer = captchaTimers.get(userJid);
    if (timer) clearTimeout(timer);
    captchaTimers.delete(userJid);
}

async function expireCaptcha(sock, groupId, userJid) {
    clearCaptchaTimer(userJid);
    const db = await loadDb();
    const grp = db.groups?.[groupId];
    const pending = grp?.captchaPending?.[userJid];
    if (!pending) return;
    delete grp.captchaPending[userJid];
    await saveDb();
    try {
        await sock.sendMessage(groupId, {
            text: `⏰ @${phoneOf(userJid)} did not solve captcha. Removed.`,
            mentions: [userJid]
        });
        await kick(sock, groupId, userJid);
    } catch (e) {
        logger.warn(`[captcha] kick failed: ${e.message}`);
    }
}

function scheduleCaptcha(sock, groupId, userJid, until) {
    clearCaptchaTimer(userJid);
    const delay = Math.max(0, until - Date.now());
    const timer = setTimeout(
        () => {
            expireCaptcha(sock, groupId, userJid).catch(e => logger.warn(`[captcha] ${e.message}`));
        },
        Math.min(delay, 2_147_483_647)
    );
    timer.unref?.();
    captchaTimers.set(userJid, timer);
}

async function startCaptcha(sock, groupId, userJid, grp) {
    const a = randomInt(1, 10);
    const b = randomInt(1, 10);
    const number = phoneOf(userJid);
    const until = Date.now() + CAPTCHA_TIMEOUT;

    if (!grp.captchaPending) grp.captchaPending = {};
    grp.captchaPending[userJid] = { answer: String(a + b), until };
    await saveDb();
    scheduleCaptcha(sock, groupId, userJid, until);

    return sock.sendMessage(groupId, {
        text: `🔐 Halo @${number}! Solve this: what is *${a} + ${b}*? (2 minutes)`,
        mentions: [userJid]
    });
}

export async function handleCaptchaAnswer(sock, m, body) {
    const from = m.key.remoteJid;
    const jid = m.key.participant || from;
    const db = await loadDb();
    const grp = db.groups?.[from];
    const pending = grp?.captchaPending?.[jid];
    if (!pending) return false;

    const passed = body.trim() === String(pending.answer);
    if (passed) {
        clearCaptchaTimer(jid);
        delete grp.captchaPending[jid];
        await saveDb();
    }

    await sock
        .sendMessage(from, {
            text: passed ? `✅ @${phoneOf(jid)} passed!` : `❌ @${phoneOf(jid)} wrong, try again!`,
            mentions: [jid]
        })
        .catch(e => logger.warn(`[captcha] ${e.message}`));
    return true;
}

async function sweepExpiredCaptchas(sock) {
    const db = await loadDb();
    const now = Date.now();
    for (const [groupId, grp] of Object.entries(db.groups || {})) {
        const pending = grp?.captchaPending;
        if (!pending) continue;
        for (const [userJid, entry] of Object.entries(pending)) {
            if ((entry.until || 0) <= now) {
                await expireCaptcha(sock, groupId, userJid);
            } else if (!captchaTimers.has(userJid)) {
                scheduleCaptcha(sock, groupId, userJid, entry.until);
            }
        }
    }
}

export function startCaptchaSweep(sock) {
    if (sweepTimer) clearInterval(sweepTimer);
    const tick = () => sweepExpiredCaptchas(sock).catch(e => logger.warn(`[captcha] sweep: ${e.message}`));
    sweepTimer = setInterval(tick, CAPTCHA_SWEEP_MS);
    sweepTimer.unref?.();
    tick();
}

function renderLeftText(template, number, metadata) {
    return template
        .replace(/@user/gi, `@${number}`)
        .replace(/@group|@subject/gi, metadata?.subject || 'group ini')
        .replace(/@desc/gi, metadata?.desc || '');
}

export async function participantsUpdate(sock, { id, participants, action }) {
    bustGroupMetaCache(id);

    const db = await loadDb();
    const grp = db.groups?.[id];
    if (!grp) return;

    try {
        let metadata = null;
        const getMeta = async () => {
            if (!metadata) metadata = await sock.groupMetadata(id).catch(() => null);
            return metadata;
        };

        for (const entry of participants) {
            const userJid = typeof entry === 'string' ? entry : entry.id || String(entry);
            const number = phoneOf(userJid);

            if (action === 'add') {
                if (isBlacklisted(userJid, grp)) {
                    await sock.sendMessage(id, {
                        text: `🚫 @${number} is on the blacklist. Removed.`,
                        mentions: [userJid]
                    });
                    await kick(sock, id, userJid).catch(() => {});
                    continue;
                }
                if (grp.captcha) await startCaptcha(sock, id, userJid, grp);
                if (grp.welcome) {
                    const meta = await getMeta();
                    const memberCount = meta?.participants?.length || 0;
                    await sock.sendMessage(id, {
                        text: `👋 Welcome @${number}!\nYou are member #${memberCount} in *${meta?.subject || 'this group'}*`,
                        mentions: [userJid]
                    });
                }
            } else if (action === 'remove') {
                clearCaptchaTimer(userJid);
                if (grp.captchaPending?.[userJid]) {
                    delete grp.captchaPending[userJid];
                    await saveDb();
                }

                if (grp.welcome) {
                    const meta = grp.leftText ? await getMeta() : null;
                    const text = grp.leftText ? renderLeftText(grp.leftText, number, meta) : `👋 Goodbye @${number}!`;
                    await sock.sendMessage(id, { text, mentions: [userJid] });
                }
            } else if (action === 'promote' || action === 'demote') {
                if (!grp.welcome) continue;
                await sock.sendMessage(id, {
                    text:
                        action === 'promote' ? `👑 @${number} promoted to admin.` : `⬇️ @${number} demoted from admin.`,
                    mentions: [userJid]
                });
            }
        }
    } catch (e) {
        logger.error(`[participantsUpdate] ${e.message}`);
    }
}
