import { getArgs } from '../../src/util/index.js';
import { toVoiceNoteOpus } from '../../src/util/index.js';
import { api } from '../../src/api/index.js';
import { msg } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';
import { logger } from '../../src/util/logger.js';

/**
 * Manual TTS / VITS plugin
 * Commands: .tts | .vits | .suara | .vn
 *
 * Usage:
 *   .tts teks yang mau diucapkan
 *   .tts rina | teks...
 *   reply pesan + .tts
 */
export default plugin('tts', 'vits', 'suara', 'vn')
    .in('tools')
    .desc('Ubah teks jadi voice note (Speechma / fallback)')
    .prefixOnly()
    .signal('User wants text-to-speech, voice note, or speak some text', [
        'tts this text',
        'ubah jadi suara',
        'bikin vn',
        'vits bacakan'
    ])
    .run(async (sock, { body, message, reply, typing, from }) => {
        const { quoted, raw } = message;
        let args = (getArgs(body) || '').trim();

        if (!args && quoted?.text) args = String(quoted.text).trim();

        if (!args) {
            return reply(
                '🎙️ *Text to Speech*\n\n' +
                    'Contoh:\n' +
                    '• `.tts Halo, ini tes suara`\n' +
                    '• `.vits Rina lagi ngomong nih`\n' +
                    '• Reply pesan lalu ketik `.tts`\n\n' +
                    '_Voice: Speechma (Rina) → Naga → ElevenLabs_'
            );
        }

        let voice;
        let text = args;
        const pipe = args.split('|').map(s => s.trim());
        if (pipe.length >= 2 && pipe[0].length < 40) {
            voice = pipe[0];
            text = pipe.slice(1).join('|').trim();
        }

        if (!text) return reply(msg('need.text') || 'Teks kosong.');

        if (text.length > 2000) {
            text = text.slice(0, 2000);
            await reply('_Teks dipotong 2000 karakter._');
        }

        await typing();
        try {
            await sock.sendPresenceUpdate('recording', from);
            const mp3 = await api.generateVoiceNote(text, voice);
            const ogg = await toVoiceNoteOpus(mp3);
            await sock.sendMessage(
                from,
                { audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: true },
                { quoted: raw }
            );
        } catch (e) {
            logger.error(`[tts plugin] ${e.message}`);
            await reply(`❌ Gagal TTS: ${e.message}`);
        }
    });
