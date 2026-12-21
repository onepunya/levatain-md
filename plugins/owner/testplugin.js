import { getArgs, truncate } from '../../src/util/index.js';
import { msg } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';
import { formatReport, loadInputs, runPluginTests, saveReport } from '../../src/tools/pluginTest.js';

const FLAGS = new Set(['light', 'full', 'show']);
const NOTE_EVERY_MS = 90_000;
const MAX_FORWARD = 8;

let running = false;

export default plugin('testplugin', 'tesplugin', 'plugintest')
    .in('owner')
    .desc('Run plugins with real input (test/plugin-inputs.json) and report what works')
    .prefixOnly()
    .ownerOnly()
    .cooldown(10)
    .run(async (sock, { body, from, raw, reply, typing }) => {
        if (running) return reply('⏳ Tes plugin masih jalan, tunggu sampai selesai.');

        const args = getArgs(body).toLowerCase().split(/\s+/).filter(Boolean);
        const flags = new Set(args.filter(arg => FLAGS.has(arg)));
        const only = args.filter(arg => !FLAGS.has(arg));

        if (flags.has('show') && (!only.length || only.includes('all'))) {
            return reply(
                'ℹ️ `show` harus dipakai dengan filter biar chat tidak banjir.\nContoh: *.testplugin play show* atau *.testplugin tools show*'
            );
        }

        const { error } = loadInputs();
        if (error) return reply(msg('fail.generic', { msg: error }));

        running = true;
        let lastNote = Date.now();

        try {
            await typing();

            const report = await runPluginTests({
                only,
                light: flags.has('light'),
                keep: flags.has('show'),
                onProgress: async ({ index, total, spec }) => {
                    if (index === 0) {
                        await reply(msg('wait.plugin_test', { count: total }));
                        lastNote = Date.now();
                    } else if (Date.now() - lastNote > NOTE_EVERY_MS) {
                        lastNote = Date.now();
                        await reply(`⏳ ${index}/${total} · lagi tes: ${spec.key}`);
                    }
                }
            });

            if (!report.results.length) {
                const hint = only.length
                    ? `Tidak ada command/kategori yang cocok dengan: ${only.join(', ')}`
                    : 'Tidak ada entri di test/plugin-inputs.json';
                return reply(`❓ ${hint}`);
            }

            await saveReport(report).catch(() => {});
            const text = formatReport(report, { full: flags.has('full') });
            await reply(truncate(`${text}\n\n_Detail lengkap: logs/plugin-test-last.json_`, 3800));

            if (flags.has('show')) {
                let sent = 0;
                for (const result of report.results) {
                    for (const item of result.forward || []) {
                        if (sent >= MAX_FORWARD) break;
                        try {
                            await sock.sendMessage(from, item, { quoted: raw });
                            sent++;
                        } catch (e) {
                            await reply(`⚠️ ${result.key}: gagal mengirim ulang hasil (${e.message})`);
                        }
                    }
                }
            }
        } catch (e) {
            await reply(msg('fail.generic', { msg: e.message }));
        } finally {
            running = false;
        }
    });
