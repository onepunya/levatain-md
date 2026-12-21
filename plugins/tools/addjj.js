import { createTemplateFromVideo } from '../../src/media/jjAnalyzer.js';
import { downloadMedia, getArgs } from '../../src/util/index.js';
import { msg } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';
import { config } from '../../src/config.js';

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_SECONDS = Math.min(45, Number(config.jj?.maxSeconds) || 30);

export default plugin('addjj', 'addtemplate', 'jjadd')
    .in('tools')
    .desc('Auto-create a JJ template from a reference video')
    .prefixOnly()
    .ownerOnly()
    .signal('Owner wants to add a new JJ template from a reference video', ['tambah template jj', 'add jj template'])
    .run(async (sock, { body, raw, message, reply, typing }) => {
        const name = String(getArgs(body) || '').trim();
        if (!name) {
            return reply(msg('jj.add_usage'));
        }

        const media = await downloadMedia(raw, message?.quoted, ['video']);
        if (!media) {
            return reply(msg('jj.add_need_video'));
        }

        if (media.buffer.length > MAX_BYTES) {
            return reply(msg('jj.add_too_large', { max: '40MB' }));
        }

        await typing();
        await reply(msg('jj.add_analyzing', { name }));

        try {
            const { template, analysis } = await createTemplateFromVideo({
                buffer: media.buffer,
                name,
                maxSeconds: MAX_SECONDS
            });

            await reply(
                msg('jj.add_done', {
                    name: template.name,
                    id: template.id,
                    duration: analysis.duration.toFixed(1),
                    slots: analysis.slots,
                    segments: analysis.segments,
                    bpm: analysis.bpm,
                    method: analysis.method
                })
            );
        } catch (e) {
            const hint = /opencv|numpy/i.test(e.message)
                ? '\n\nInstall: `pkg install opencv-python` or `pip install opencv-python-headless numpy`'
                : '';
            await reply(msg('fail.generic', { msg: e.message + hint }));
        }
    });
