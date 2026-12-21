import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { timingSafeEqual } from 'crypto';
import { fileURLToPath } from 'url';
import { logger, recentCommands, recentLogs } from '../util/logger.js';
import { getLocalIps, getHostname, getCachedIpInfo, lookupPublicIp } from '../api/iplookup.js';
import { getTunnelUrl } from './tunnel.js';
import { formatUptimeFull } from '../util/utils.js';
import { config } from '../config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.join(__dirname, 'dashboard-client');

const startTime = Date.now();

function pluginBreakdown() {
    const plugins = global.plugins;
    if (!plugins || !plugins.size) return {};
    const byTag = {};
    const seen = new Set();
    for (const [, p] of plugins) {
        if (seen.has(p.run)) continue;
        seen.add(p.run);
        const tag = p.meta?.interface?.tag || 'lainnya';
        byTag[tag] = (byTag[tag] || 0) + 1;
    }
    return byTag;
}

function maskNumber(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return digits.length > 4 ? `${'•'.repeat(Math.min(8, digits.length - 4))}${digits.slice(-4)}` : '(hidden)';
}

function topUsers(db, limit = 5) {
    return Object.entries(db.users || {})
        .map(([id, u]) => ({ id: maskNumber(id), name: u.name || 'User', hit: u.hit || 0 }))
        .sort((a, b) => b.hit - a.hit)
        .filter(u => u.hit > 0)
        .slice(0, limit);
}

export function getStatus() {
    const db = global.db || { users: {}, groups: {} };
    const totalCommands = Object.values(db.users || {}).reduce((sum, u) => sum + (u.hit || 0), 0);
    const ipInfo = getCachedIpInfo();
    const load = os.loadavg();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();

    return {
        botName: global.botName || 'Bot',
        connected: !!global.botConnected,
        uptime: formatUptimeFull(Date.now() - startTime),
        plugins: global.plugins?.size || 0,
        pluginBreakdown: pluginBreakdown(),
        owner: global.owner ? maskNumber(global.owner) : '(not set)',
        memory: (process.memoryUsage().rss / 1024 / 1024).toFixed(1),
        memTotalMB: Number((totalMem / 1024 / 1024).toFixed(0)),
        memFreeMB: Number((freeMem / 1024 / 1024).toFixed(0)),
        memPct: (((totalMem - freeMem) / totalMem) * 100).toFixed(1),
        totalUsers: Object.keys(db.users || {}).length,
        totalGroups: Object.keys(db.groups || {}).length,
        totalCommands,
        topUsers: topUsers(db),
        recentCommands,
        recentLogs: recentLogs.slice(0, 15),
        server: {
            hostname: getHostname(),
            localIps: getLocalIps(),
            publicIp: ipInfo.publicIp,
            tunnelUrl: getTunnelUrl(),
            city: ipInfo.city,
            country: ipInfo.country,
            isp: ipInfo.isp,
            platform: `${os.platform()} ${os.release()}`,
            arch: os.arch(),
            nodeVer: process.version,
            pid: process.pid,
            cpuModel: os.cpus()?.[0]?.model || '-',
            cpuCores: os.cpus()?.length || 0,
            loadavg: load.map(n => n.toFixed(2))
        }
    };
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml'
};

function sendIndex(res) {
    fs.readFile(path.join(CLIENT_DIR, 'index.html'), 'utf8', (err, html) => {
        res.statusCode = err ? 404 : 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
            err ? 'Not found' : html.replaceAll('{{persona}}', String(config.bot.persona).replace(/[<>&\"']/g, ''))
        );
    });
}

function isLocalRequest(req) {
    const address = String(req.socket.remoteAddress || '');
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isAuthorized(req) {
    const password = config.dashboard.password;
    if (!password) return isLocalRequest(req);
    const header = String(req.headers.authorization || '');
    const match = header.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
    if (!match) return false;
    let supplied;
    try {
        supplied = Buffer.from(match[1], 'base64').toString('utf8');
    } catch {
        return false;
    }
    const expected = Buffer.from(`${config.dashboard.username}:${password}`);
    const actual = Buffer.from(supplied);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function serveStatic(req, res, pathname) {
    if (!pathname.startsWith('/dashboard-client/')) return false;
    if (pathname === '/dashboard-client/index.html') {
        sendIndex(res);
        return true;
    }

    const rel = pathname.slice('/dashboard-client/'.length);
    const full = path.resolve(CLIENT_DIR, rel);
    const relativePath = path.relative(CLIENT_DIR, full);
    if (
        !relativePath ||
        relativePath === '..' ||
        relativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativePath)
    ) {
        res.statusCode = 403;
        res.end('Forbidden');
        return true;
    }

    fs.readFile(full, (err, data) => {
        if (err) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Not found');
            return;
        }
        const ext = path.extname(full);
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
        res.end(data);
    });
    return true;
}

export function startDashboard(port) {
    const server = http.createServer((req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cache-Control', 'no-store');

        if (!isAuthorized(req)) {
            res.statusCode = config.dashboard.password ? 401 : 403;
            if (config.dashboard.password)
                res.setHeader('WWW-Authenticate', 'Basic realm="Levatain Dashboard", charset="UTF-8"');
            res.end(
                config.dashboard.password
                    ? 'Authentication required'
                    : 'Dashboard hanya tersedia dari localhost. Atur DASHBOARD_PASSWORD untuk akses jarak jauh.'
            );
            return;
        }

        let pathname;
        try {
            pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
        } catch {
            res.statusCode = 400;
            res.end('Bad request');
            return;
        }

        if (pathname === '/api/status') {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(getStatus()));
            return;
        }

        if (serveStatic(req, res, pathname)) return;
        sendIndex(res);
    });

    const host = config.dashboard.password && config.dashboard.public ? '0.0.0.0' : '127.0.0.1';
    if (config.dashboard.public && !config.dashboard.password)
        logger.warn('DASHBOARD_PUBLIC diabaikan: DASHBOARD_PASSWORD belum diatur.');
    server.listen(port, host, () => {
        logger.success(
            `Dashboard listen ${host}:${port}${config.dashboard.password ? ' (Basic Auth aktif)' : ' (localhost-only)'}`
        );
        lookupPublicIp({ force: true }).catch(() => {});
    });

    return server;
}
