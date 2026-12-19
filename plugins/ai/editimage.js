import { getArgs, downloadMedia } from '../../src/util/index.js';
import { msg } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';
import { editImageWithPrompt, hasMagicHourKeys } from '../../src/ai/magichour.js';

export default plugin('editimage', 'aiedit')
    .in('ai')
    .desc('Edit image using AI prompt (Magic Hour)')
    .prefixOnly()
    .ai({
        trigger: 'User asks to edit an image with AI using a prompt',
        examples: ['editimage put black glasses on the face', 'aiedit change background to beach'],
        args: { input: 'Edit prompt (reply/send image)' },
    })
    .run(async (sock, {
        body,
        message,
        raw,
        reply,
        typing
    }) => {
        const prompt = getArgs(body);

        if (!prompt) {
            return reply(msg('need.editimage'));
        }

        const result = await downloadMedia(raw, message.quoted, ['image']);
        if (!result) {
            return reply(msg('need.image'));
        }

        if (!hasMagicHourKeys()) {
            return reply(msg('fail.feature_magic'));
        }

        await typing();
        await reply(msg('wait.upload_ai'));

        try {
            const imageUrl = await editImageWithPrompt({
                buffer: result.buffer,
                mimetype: result.mimetype,
                prompt,
                onStarted: (projectId) => reply(msg('wait.drawing', { id: projectId })),
            });

            await reply({
                image: { url: imageUrl },
                caption: `🎨 *AI Image Editor*\n\n*Prompt:* ${prompt}`
            });
        } catch (e) {
            await reply(msg('fail.generic', { msg: e.message }));
        }
    });
