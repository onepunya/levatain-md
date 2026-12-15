import 'dotenv/config';
import { initGlobals } from '../src/core/globals.js';
import { formatReport, runPluginTests, saveReport } from '../src/tools/pluginTest.js';

const args = process.argv.slice(2);
const flags = new Set(args.filter(arg => arg.startsWith('--')));
const only = args.filter(arg => !arg.startsWith('--'));
const delay = Number((args.find(arg => arg.startsWith('--delay=')) || '').split('=')[1]);

initGlobals();

const report = await runPluginTests({
    only,
    light: flags.has('--light'),
    retries: flags.has('--no-retry') ? 0 : 1,
    ...(Number.isFinite(delay) && delay >= 0 && args.some(arg => arg.startsWith('--delay=')) ? { delayMs: delay } : {}),
    onProgress: ({ index, total, spec }) => console.log(`[${index + 1}/${total}] ${spec.key}`),
});

console.log(`\n${formatReport(report, { full: flags.has('--full'), bold: (text) => text })}`);

const saved = await saveReport(report).catch(() => null);
if (saved) console.log(`\nDetail lengkap: ${saved}`);

process.exit(report.error || report.results.some(entry => entry.status === 'fail') ? 1 : 0);
