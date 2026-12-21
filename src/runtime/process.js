import { logger } from '../util/index.js';
import { flushDb } from '../storage/db.js';
import { stopCloudflaredTunnel } from '../dashboard/tunnel.js';

let shuttingDown = false;

async function shutdown(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    const timeout = new Promise(resolve => setTimeout(resolve, 8000));
    try {
        await Promise.race([flushDb(), timeout]);
    } catch {}
    try {
        global.sock?.end?.();
    } catch {}
    try {
        global.dashboardServer?.close?.();
    } catch {}
    try {
        stopCloudflaredTunnel();
    } catch {}
    process.exit(exitCode);
}

export function guardProcess() {
    process.on('SIGINT', () => shutdown(0));
    process.on('SIGTERM', () => shutdown(0));
    process.on('uncaughtException', e => {
        logger.error(`[uncaughtException] ${e?.stack || e?.message || e}`);
        shutdown(1);
    });
    process.on('unhandledRejection', reason => {
        logger.error(`[unhandledRejection] ${reason?.stack || reason?.message || reason}`);
    });
}
