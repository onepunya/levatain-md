import { randomUUID } from 'crypto';
import 'dotenv/config';

function required(name) {
    const val = process.env[name];
    if (!val) {
        console.error(`[config] ENV "${name}" wajib diisi tapi kosong. Cek file .env kamu (lihat .env.example).`);
        process.exit(1);
    }
    return val;
}

function resolveDashboardPort() {
    const candidates = [
        ['DASHBOARD_PORT', process.env.DASHBOARD_PORT],
        ['SERVER_PORT', process.env.SERVER_PORT],
        ['PORT', process.env.PORT]
    ];
    for (const [source, raw] of candidates) {
        if (raw === undefined || raw === null || String(raw).trim() === '') continue;
        const n = Number(String(raw).trim());
        if (Number.isFinite(n) && n > 0 && n <= 65535) {
            resolveDashboardPort._source = source;
            return Math.floor(n);
        }
    }
    resolveDashboardPort._source = 'default';
    return 3000;
}

const text = (name, fallback = '') => String(process.env[name] || '').trim() || fallback;

const num = (name, fallback) => {
    const n = Number(text(name, String(fallback)));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const flag = (name, fallback = true) => text(name, String(fallback)).toLowerCase() !== 'false';

const plan = (key, label, limit, days = 0, price = 0) => ({
    max: num(`PLAN_${key}_LIMIT`, limit),
    days: days && num(`PLAN_${key}_DAYS`, days),
    price: price && num(`PLAN_${key}_PRICE`, price),
    label
});

const botName = text('BOT_NAME', 'Levatain-MD');
const persona = text('BOT_PERSONA', 'Levatain');
const pairingNumber = required('PAIRING_NUMBER').replace(/\D/g, '');
if (pairingNumber.length < 8 || pairingNumber.length > 15) {
    console.error('[config] PAIRING_NUMBER harus berisi 8–15 digit termasuk kode negara.');
    process.exit(1);
}
const dashboardPassword = text('DASHBOARD_PASSWORD');

// Akun DeepSeek web: DEEPSEEK_TOKEN_1.._5 (atau DEEPSEEK_TOKEN untuk akun pertama), lengkap dengan
// DEEPSEEK_COOKIE_n / DEEPSEEK_DEVICE_ID_n / DEEPSEEK_SHUMEI_ID_n dari browser akun itu.
function deepseekAccounts() {
    const pick = (name, suffix) =>
        process.env[name + suffix] ||
        (suffix === '' ? process.env[`${name}_1`] : suffix === '_1' ? process.env[name] : '') ||
        '';
    const accounts = [];
    const seen = new Set();
    for (const suffix of ['', '_1', '_2', '_3', '_4', '_5']) {
        const token = pick('DEEPSEEK_TOKEN', suffix).trim();
        if (!token || seen.has(token)) continue;
        seen.add(token);
        accounts.push({
            name: `deepseek-web-${accounts.length + 1}`,
            token,
            cookie: pick('DEEPSEEK_COOKIE', suffix).trim(),
            deviceId: pick('DEEPSEEK_DEVICE_ID', suffix).trim() || randomUUID(),
            shumeiId: pick('DEEPSEEK_SHUMEI_ID', suffix).trim(),
            hifDliq: pick('DEEPSEEK_HIF_DLIQ', suffix).trim(),
            hifLeim: pick('DEEPSEEK_HIF_LEIM', suffix).trim()
        });
    }
    return accounts;
}

export const config = {
    bot: {
        name: botName,
        persona,
        triggers: text('BOT_TRIGGERS', 'lev,levatain,leva')
            .split(',')
            .map(w => w.trim())
            .filter(Boolean),
        stickerPack: text('STICKER_PACK', botName),
        stickerAuthor: text('STICKER_AUTHOR', persona),
        repoUrl: text('BOT_REPO_URL', 'https://github.com/onepunya/levatain-md.git'),
        communityUrl: text('BOT_COMMUNITY_URL', 'https://bit.ly/4xcwdXq'),
        link: process.env.BOT_LINK || 'https://levatain-wabot.edgeone.app/',
        thumb:
            process.env.BOT_THUMB ||
            'https://raw.githubusercontent.com/onepunya/animes/refs/heads/main/watermark-removed-47041.png'
    },

    pairingNumber,
    pairingCodeLabel: text('PAIRING_CODE_LABEL', 'PAIRING CODE'),
    pairingCodeSeparator: process.env.PAIRING_CODE_SEPARATOR ?? '-',
    pairingCodeGroupSize: Math.max(1, Math.min(8, Math.floor(num('PAIRING_CODE_GROUP_SIZE', 4)) || 4)),
    pairingCodeDelayMs: Math.max(500, Math.min(15_000, Math.floor(num('PAIRING_CODE_DELAY_MS', 3000)) || 3000)),

    owner: {
        number: process.env.OWNER_NUMBER || '',
        lid: process.env.OWNER_LID ? process.env.OWNER_LID.replace(/\D/g, '') + '@lid' : null
    },

    jj: {
        width: Number(process.env.JJ_WIDTH) || 720,
        height: Number(process.env.JJ_HEIGHT) || 1280,
        maxSeconds: Number(process.env.JJ_MAX_SECONDS) || 30,
        fps: Number(process.env.JJ_FPS) || 30,
        preset: process.env.JJ_PRESET || 'veryfast',
        crf: Number(process.env.JJ_CRF) || 23
    },
    ai: {
        deepseek: {
            accounts: deepseekAccounts(),
            apiKey: process.env.DEEPSEEK_API_KEY || '',
            apiBase: process.env.DEEPSEEK_API_BASE || 'https://api.deepseek.com',
            apiModel: process.env.DEEPSEEK_API_MODEL || 'deepseek-chat',
            thinking: process.env.DEEPSEEK_THINKING === 'true',
            search: process.env.DEEPSEEK_SEARCH === 'true',
            deleteSession: process.env.DEEPSEEK_DELETE_SESSION !== 'false',
            timeoutMs: Math.max(15_000, Number(process.env.DEEPSEEK_TIMEOUT_MS) || 90_000)
        },
        gemini: {
            cookie: process.env.GEMINI_COOKIE || '',
            apiKey: process.env.GEMINI_API_KEY || '',
            model: process.env.GEMINI_MODEL || 'gemini-2.5-flash'
        }
    },

    agent: {
        maxSteps: Math.max(1, Number(process.env.AGENT_MAX_STEPS) || 8),
        timeoutMs: Math.max(10_000, Number(process.env.AGENT_TIMEOUT_MS) || 300_000),
        maxStepsUser: Math.max(1, Number(process.env.AGENT_MAX_STEPS_USER) || 4),
        timeoutMsUser: Math.max(10_000, Number(process.env.AGENT_TIMEOUT_MS_USER) || 90_000),
        userStepsPerHour: Math.max(0, Number(process.env.AGENT_USER_STEPS_PER_HOUR) || 40),
        maxParallel: Math.min(6, Math.max(1, Number(process.env.AGENT_MAX_PARALLEL) || 4))
    },

    limits: {
        resetHours: num('LIMIT_RESET_HOURS', 3) || 3,
        plans: {
            free: plan('FREE', 'Free', 100),
            registered: plan('REGISTERED', 'Registered', 200),
            basic: plan('BASIC', 'Basic', 300, 7, 5000),
            pro: plan('PRO', 'Pro', 500, 16, 10000),
            max: plan('MAX', 'Max', 1000, 30, 20000)
        }
    },

    praise: {
        target: text('PRAISE_TARGET').replace(/\D/g, '')
    },

    browser: {
        firecrawlKey: text('FIRECRAWL_API_KEY'),
        firecrawlUrl: text('FIRECRAWL_API_URL', 'https://api.firecrawl.dev/v2'),
        chromiumPath: text('CHROMIUM_PATH'),
        remoteUrl: text('BROWSER_REMOTE_URL'),
        remoteKey: text('BROWSER_REMOTE_KEY'),
        ownerOnly: flag('BROWSER_OWNER_ONLY')
    },

    site: {
        max: Math.max(1, num('SITE_MAX', 3) || 3),
        ttlMin: Math.max(1, num('SITE_TTL_MIN', 60) || 60)
    },

    dashboard: {
        username: text('DASHBOARD_USER', 'admin'),
        password: dashboardPassword,
        public: flag('DASHBOARD_PUBLIC', false),
        logChatContent: flag('LOG_CHAT_CONTENT', false),
        aiProgress: flag('AI_PROGRESS', true)
    },

    tunnel: {
        enabled: flag('CLOUDFLARE_TUNNEL', false) && flag('TUNNEL_ENABLED', true) && Boolean(dashboardPassword),
        download: flag('CLOUDFLARE_TUNNEL_DOWNLOAD', true)
    },

    geminiPushId: text('GEMINI_PUSH_ID', 'feeds/mcudyrk2a4khkz'),

    timezone: process.env.BOT_TIMEZONE || 'Asia/Jakarta',

    tts: {
        nagaApiKey: process.env.NAGA_API_KEY || '',
        twoCaptchaKey: process.env.TWOCAPTCHA_KEY || '',
        speechmaVoice: process.env.SPEECHMA_VOICE || 'ai-id-id-meditation-f',
        // AI_VOICE_CHAT=false/0/off/no (huruf besar/kecil bebas) → chat AI balas teks
        voiceChat: !['false', '0', 'off', 'no'].includes(
            String(process.env.AI_VOICE_CHAT ?? 'true')
                .trim()
                .toLowerCase()
        )
    },

    giphy: {
        apiKey: process.env.GIPHY_API_KEY || ''
    },

    magicHour: {
        keys: [process.env.MAGICHOUR_KEY_1, process.env.MAGICHOUR_KEY_2, process.env.MAGICHOUR_KEY_3].filter(Boolean)
    },

    translateEmail: process.env.TRANSLATE_EMAIL || '',
    dashboardPort: resolveDashboardPort(),
    dashboardPortSource: null,
    debug: process.env.DEBUG === 'true',

    github: {
        token: process.env.GITHUB_TOKEN || '',
        repo: process.env.GITHUB_REPO || '',
        path: process.env.GITHUB_DB_PATH || 'database/db.json'
    },

    githubSync: {
        token: process.env.GITHUB_SYNC_TOKEN || process.env.GITHUB_TOKEN || '',
        repo: process.env.GITHUB_SYNC_REPO || '',
        branch: process.env.GITHUB_SYNC_BRANCH || 'main'
    }
};

config.dashboardPortSource = resolveDashboardPort._source || 'default';

const { gemini: gm } = config.ai;
if (!gm.cookie && !gm.apiKey) {
    console.warn(
        '[config] Warning: GEMINI_COOKIE and GEMINI_API_KEY are both empty, the AI chat feature will not work.'
    );
}
