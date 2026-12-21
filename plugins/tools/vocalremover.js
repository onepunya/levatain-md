import { downloadMedia, runFfmpegTempFile } from '../../src/util/index.js';
import { plugin } from '../../src/core/plugin.js';
import { fetchBufferLimited, assertBufferUnderLimit } from '../../src/media/mediaLimit.js';
import { removeVocals } from '../../src/api/vocalremover.js';

export default plugin('vocalremover', 'hapusvokal')
    .in('tools')
    .desc('Pisahkan vokal dan musik dari audio/video')
    .prefixOnly()
    .cooldown(30)
    .signal('User asks to remove vocals or get the instrumental of a song', [
        'hapusvokal',
        'remove vocals from this',
        'bikin karaoke dong'
    ])
    .run(async (sock, { message, raw, reply, typing }) => {
        const media = await downloadMedia(raw, message.quoted, ['audio', 'video']);
        if (!media) return reply('Kirim atau reply audio/video dengan perintah .hapusvokal');

        await typing();
        try {
            assertBufferUnderLimit(media.buffer);
            const mp3 = await runFfmpegTempFile(media.buffer, {
                inExt: media.type === 'video' ? 'mp4' : 'bin',
                outExt: 'mp3',
                idPrefix: 'vocal',
                configure: c => c.noVideo().audioCodec('libmp3lame').audioBitrate(128).format('mp3')
            });

            await reply('Sedang memisahkan vokal, tunggu sebentar...');
            const result = await removeVocals(mp3);
            for (const [file, fileName] of [
                [result.music, 'musik.mp3'],
                [result.vocal, 'vokal.mp3']
            ]) {
                if (!file?.url) continue;
                const audio = await fetchBufferLimited(file.url);
                await reply({ audio, mimetype: 'audio/mpeg', fileName });
            }
        } catch (e) {
            await reply(`Gagal memisahkan vokal: ${e.message}`);
        }
    });
