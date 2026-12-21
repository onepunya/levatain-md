import fs from 'fs';
import chalk from 'chalk';
import { config } from '../config.js';

try {
    fs.mkdirSync('./logs', { recursive: true });
} catch {}

const RING_LIMIT = 30;
const LOG_FILE = './logs/bot.log';
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const LOG_BACKUPS = 3;
export const recentCommands = [];
export const recentLogs = [];

const time = () =>
    new Date().toLocaleString('id-ID', {
        timeZone: config.timezone,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });

const clean = value =>
    String(value ?? '')
        .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
        .replace(/[\r\t]+/g, ' ')
        .replace(/\n+/g, ' ')
        .trim();

const pushRing = (arr, item) => {
    arr.unshift(item);
    if (arr.length > RING_LIMIT) arr.length = RING_LIMIT;
};

function rotateLogIfNeeded(nextBytes) {
    try {
        if (!fs.existsSync(LOG_FILE) || fs.statSync(LOG_FILE).size + nextBytes <= MAX_LOG_BYTES) return;
        const oldest = `${LOG_FILE}.${LOG_BACKUPS}`;
        try {
            fs.unlinkSync(oldest);
        } catch {}
        for (let i = LOG_BACKUPS - 1; i >= 1; i--) {
            const from = `${LOG_FILE}.${i}`;
            const to = `${LOG_FILE}.${i + 1}`;
            if (fs.existsSync(from)) fs.renameSync(from, to);
        }
        fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    } catch {}
}

const writeLog = (level, message) => {
    const line = `[${time()}] [${level}] ${clean(message)}\n`;
    try {
        rotateLogIfNeeded(Buffer.byteLength(line));
        fs.appendFileSync(LOG_FILE, line);
    } catch {}
};

const LEVEL_STYLE = {
    INFO: { label: 'INFO   ', color: chalk.blue },
    SUCCESS: { label: 'SUCCESS', color: chalk.green },
    WARN: { label: 'WARN   ', color: chalk.yellow },
    ERROR: { label: 'ERROR  ', color: chalk.red },
    DEBUG: { label: 'DEBUG  ', color: chalk.gray }
};

const log = (level, rawMessage) => {
    const message = clean(rawMessage);
    const { label, color } = LEVEL_STYLE[level];
    console.log(`${chalk.cyan(`[${time()}]`)} ${color(label)} => ${message}`);
    writeLog(level, message);
    pushRing(recentLogs, { level, msg: message, time: time() });
};

const shortId = id => {
    const local = String(id || '?')
        .split('@')[0]
        .slice(0, 32);
    return local.length > 4 ? local.replace(/\d(?=\d{4})/g, '•') : local.slice(0, 15);
};

export const logger = {
    info: message => log('INFO', message),
    success: message => log('SUCCESS', message),
    warn: message => log('WARN', message),
    error: message => log('ERROR', message),
    debug: message => {
        if (config.debug) log('DEBUG', message);
    },

    pairing: (code, label = 'PAIRING CODE') => {
        const safeCode = clean(code);
        const safeLabel = clean(label).slice(0, 32) || 'PAIRING CODE';
        const stamp = chalk.cyan(`[${time()}]`);
        console.log(
            `\n${stamp} ${chalk.magenta.bold(`╭─ ${safeLabel} ─╮`)}\n${chalk.magenta('             ')}${chalk.bgMagenta.white.bold(`  ${safeCode}  `)}\n${chalk.magenta('             ╰────────────────╯')}\n`
        );
    },

    cmd: (sender, cmd) => {
        const short = shortId(sender);
        const command = clean(cmd).slice(0, 120);
        console.log(
            `${chalk.cyan(`[${time()}]`)} ${chalk.magenta('EXEC   ')} => ${chalk.bgMagenta.black(` ${command} `)} by ${chalk.yellow(short)}`
        );
        writeLog('CMD', `${command} by ${short}`);
        pushRing(recentCommands, { cmd: command, sender: short, time: time() });
        pushRing(recentLogs, { level: 'CMD', msg: `${command} — ${short}`, time: time() });
    },

    chat: (sender, text, { isGroup = false, groupName = '' } = {}) => {
        const short = shortId(sender);
        const raw = String(text || '')
            .replace(/\s+/g, ' ')
            .trim();
        const snippet = config.dashboard.logChatContent
            ? clean(raw).slice(0, 80)
            : `[message hidden · ${raw.length} chars]`;
        const where = isGroup ? ` @ ${clean(groupName || 'group').slice(0, 40)}` : '';
        console.log(
            `${chalk.cyan(`[${time()}]`)} ${chalk.blueBright('CHAT   ')} => ${chalk.yellow(short)}${chalk.gray(where)}: ${snippet}`
        );
        writeLog('CHAT', `${short}${where}: ${snippet}`);
        pushRing(recentLogs, { level: 'CHAT', msg: `${short}${where}: ${snippet}`, time: time() });
    }
};
