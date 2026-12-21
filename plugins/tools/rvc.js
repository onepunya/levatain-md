import { readFileSync, writeFileSync } from 'node:fs';
import { downloadMedia, getArgs, runFfmpegTempFile } from '../../src/util/index.js';
import { ProgressMessage } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';
import { assertBufferUnderLimit } from '../../src/media/mediaLimit.js';
import { AisongMakerClient } from '../../src/api/aisongmaker.js';
import { ensureAisongSession, syncAisongSession } from '../ai/songgen.js';
import { findVoiceModel, listVoiceModels } from '../../src/api/voicemodels.js';

const SESSION_FILE = new URL('../../.aisong-session.json', import.meta.url);
let saved = {};
try {
    saved = JSON.parse(readFileSync(SESSION_FILE, 'utf8'));
} catch {}

const lastLogs = new Map();
const sendLog = (sock, from, raw, log) =>
    sock.sendMessage(
        from,
        {
            document: Buffer.from(JSON.stringify(log, null, 2)),
            mimetype: 'application/json',
            fileName: 'rvc-last-log.json'
        },
        { quoted: raw }
    );

let client;
const getClient = () =>
    (client ??= new AisongMakerClient({
        ...saved,
        onSessionUpdate: s => {
            syncAisongSession(s);
            writeFileSync(SESSION_FILE, JSON.stringify(s), { mode: 0o600 });
        }
    }));

export default plugin('rvc', 'vcover')
    .in('tools')
    .desc('Voice cover AI dengan suara karakter fiksi')
    .prefixOnly()
    .cooldown(60)
    .signal('User asks to make a voice cover from audio with a fictional character voice', ['.rvc miku', '.rvc list'])
    .run(async (sock, { body, message, raw, reply, typing, from }) => {
        const input = String(getArgs(body) || '').trim();
        if (!input || /^list\b/i.test(input)) {
            const list = listVoiceModels(input.replace(/^list\b/i, '').trim()).map(m => `• ${m.title} (${m.tag})`);
            return reply(`Reply audio dengan .rvc <nama>\n\n${list.join('\n') || 'Model tidak ditemukan.'}`);
        }

        if (/^log$/i.test(input)) {
            const last = lastLogs.get(from);
            return last ? sendLog(sock, from, raw, last) : reply('Belum ada log RVC di chat ini.');
        }

        const voice = findVoiceModel(input);
        if (!voice) return reply('Model tidak ditemukan. Cek .rvc list');

        const media = await downloadMedia(raw, message.quoted, ['audio']);
        if (!media) return reply(`Reply audio dengan .rvc ${voice.title}`);

        await typing();
        const bar = new ProgressMessage(sock, from, raw);
        const label = step => `🎤 Voice cover: ${voice.title}\n${step}`;
        const log = { voice: voice.title, start: new Date().toISOString(), steps: [] };
        lastLogs.set(from, log);
        const note = (step, info) => {
            const entry = { at: new Date().toISOString(), step, info };
            log.steps.push(entry);
            console.log('[rvc]', step, JSON.stringify(info ?? ''));
        };
        const show = (step, percent) => bar.update(label(step), percent, true).catch(() => {});
        await bar.start(label('Menyiapkan audio'), 5).catch(() => {});

        let timer;
        try {
            assertBufferUnderLimit(media.buffer);
            const api = getClient();

            syncAisongSession(saved);
            await show('Memeriksa sesi AisongMaker', 8);
            const session = await ensureAisongSession({
                minCredit: 10,
                onStatus: status => show(status, 10)
            });
            api.setSession(session);
            if (session.fresh) {
                writeFileSync(
                    SESSION_FILE,
                    JSON.stringify({
                        accessToken: session.accessToken,
                        refreshToken: session.refreshToken,
                        email: session.email
                    }),
                    { mode: 0o600 }
                );
            }

            await show('Mengunggah audio', 15);
            const mp3 = await runFfmpegTempFile(media.buffer, {
                inExt: 'bin',
                outExt: 'mp3',
                idPrefix: 'rvc',
                configure: c => c.audioCodec('libmp3lame').audioBitrate(128).format('mp3')
            });
            const uploaded = await api.uploadSongAudio(mp3);
            note('upload', uploaded);
            const { url } = uploaded;

            await show('Membuat job cover', 30);
            const channelId = voice.channel_id;
            const created = await api.createSongCover({
                url,
                voiceModel: voice.id,
                voiceModelKey: voice.key,
                title: `Cover ${voice.title}`,
                imgUrl: voice.img,
                channelId
            });
            note('create', created);
            const id =
                typeof created === 'string' ? created : (created?.id ?? created?.generationId ?? created?.songId);
            if (!id) throw new Error('ID cover tidak ada');

            let percent = 35;
            await show('Memproses suara (perkiraan)', percent);
            timer = setInterval(() => {
                percent = Math.min(85, percent + 5);
                bar.update(label('Memproses suara (perkiraan)'), percent).catch(() => {});
            }, 6000);
            let lastPoll = '';
            const data = await api.waitForSongCover(id, {
                channelId,
                onProgress: res => {
                    const now = JSON.stringify(res);
                    if (now !== lastPoll) note('poll', res);
                    lastPoll = now;
                }
            });
            clearInterval(timer);
            const audioUrl =
                data?.url ||
                data?.audioUrl ||
                data?.audio_url ||
                data?.data?.url ||
                data?.data?.audioUrl ||
                data?.data?.audio_url;

            if (typeof audioUrl !== 'string' || !/^https?:\/\//i.test(audioUrl)) {
                throw new Error(
                    `Cover selesai, tetapi URL audio tidak ditemukan: ${JSON.stringify(data).slice(0, 500)}`
                );
            }

            await show('Mengunduh hasil', 90);
            const res = await fetch(audioUrl, { signal: AbortSignal.timeout(120000) });
            const file = Buffer.from(await res.arrayBuffer());
            note('download', {
                url: audioUrl,
                status: res.status,
                type: res.headers.get('content-type'),
                bytes: file.length
            });
            if (!res.ok || !file.length) throw new Error(`Unduh hasil gagal (HTTP ${res.status}, ${file.length} byte)`);

            // WhatsApp sering gagal memutar WAV, jadi ubah ke MP3 dulu
            const output = await runFfmpegTempFile(file, {
                inExt: 'bin',
                outExt: 'mp3',
                idPrefix: 'rvc-out',
                configure: c => c.noVideo().audioCodec('libmp3lame').audioBitrate(128).format('mp3')
            });
            note('convert', { bytes: output.length });

            await show('Mengirim audio ke WhatsApp', 95);
            const sent = await sock.sendMessage(
                from,
                {
                    audio: output,
                    mimetype: 'audio/mpeg',
                    fileName: `Cover ${voice.title}.mp3`,
                    ptt: false
                },
                { quoted: raw }
            );
            note('send', { id: sent?.key?.id ?? null, status: sent?.status ?? null });
            if (!sent?.key) throw new Error('WhatsApp tidak mengembalikan ID pesan');
            await bar.done(`${label('✅ Selesai, audio terkirim')}\n[████████████] 100%`);
        } catch (e) {
            clearInterval(timer);
            note('error', { message: e.message, status: e.status, body: e.body, stack: e.stack });
            await bar.fail(`Gagal membuat cover: ${e.message}`).catch(() => {});
            await sendLog(sock, from, raw, log).catch(err => console.error('[rvc] gagal kirim log', err));
        } finally {
            clearInterval(timer);
        }
    });
