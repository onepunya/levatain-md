import { injectExif, makeSticker } from '../../src/util/sticker.js';
import { downloadMedia, getArgs } from '../../src/util/index.js';
import { msg } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';

export default plugin('swm', 'wm')
    .in('tools')
    .desc('Set the sticker author watermark (pack name + author shown under the sticker)')
    .prefixOnly()
    .signal('User asks to set or change the author watermark under a sticker', [
        'swm @username',
        'wm my name'
    ])
    .run(async (sock, { body, message, raw, pushname, typing, reply, send }) => {
        const text = getArgs(body).trim();
        if (!text) {
            return reply(
                `❌ Provide the sticker author name.\n\n` +
                    `Format:\n` +
                    `*.swm nama author* (reply/send image, video, or sticker)\n` +
                    `Alias: *.wm nama author*`
            );
        }

        const result = await downloadMedia(raw, message.quoted, ['image', 'video', 'sticker']);
        if (!result) {
            return reply('❌ Send or reply to an image/video/sticker first.');
        }

        await typing();
        try {
            const pack = global.botName || '';
            const isWebp =
                result.buffer.length > 12 &&
                result.buffer.toString('ascii', 0, 4) === 'RIFF' &&
                result.buffer.toString('ascii', 8, 12) === 'WEBP';

            if (isWebp) {
                await send({ sticker: injectExif(result.buffer, pack, text) });
                return;
            }

            const buffer = await makeSticker(result.buffer, {
                type: result.type,
                mimetype: result.mimetype || '',
                pack,
                author: text,
                mode: 'orig'
            });
            await send({ sticker: buffer });
        } catch (e) {
            await reply(msg('fail.generic', { msg: e.message }));
        }
    });
