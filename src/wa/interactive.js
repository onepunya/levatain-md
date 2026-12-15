import {
    proto,
    generateWAMessageFromContent,
    prepareWAMessageMedia,
} from '@whiskeysockets/baileys';
import { logger } from '../util/logger.js';
import { runFfmpegTempFile } from '../util/utils.js';
import { detectDevice, supportsInteractive } from './device.js';
import { assertPublicUrl } from '../ai/web.js';

export function unwrapMessage(message) {
    if (!message) return {};
    return message.ephemeralMessage?.message
        || message.viewOnceMessage?.message
        || message.viewOnceMessageV2?.message
        || message.viewOnceMessageV2Extension?.message
        || message.documentWithCaptionMessage?.message
        || message.editedMessage?.message
        || message;
}

function nativeFlowId(ir) {
    const json = ir?.nativeFlowResponseMessage?.paramsJson;
    if (!json) return '';
    try {
        const p = JSON.parse(json);
        return String(p.id || p.selectedId || p.rowId || p.row_id || '').trim();
    } catch {
        return '';
    }
}

export function extractBody(m) {
    const msg = unwrapMessage(m?.message);
    return msg.conversation
        || msg.extendedTextMessage?.text
        || msg.imageMessage?.caption
        || msg.videoMessage?.caption
        || msg.documentMessage?.caption
        || msg.buttonsResponseMessage?.selectedButtonId
        || msg.templateButtonReplyMessage?.selectedId
        || msg.listResponseMessage?.singleSelectReply?.selectedRowId
        || nativeFlowId(msg.interactiveResponseMessage)
        || msg.interactiveResponseMessage?.body?.text
        || '';
}

const VIDEO_RE = /\.(mp4|mov|webm|gif)(\?.*)?$/i;
const mediaCache = new Map();
const MEDIA_CACHE_TTL = 10 * 60_000;
const MAX_MEDIA_DOWNLOAD = 15 * 1024 * 1024;
const MAX_MEDIA_CACHE = 12 * 1024 * 1024;
let mediaCacheBytes = 0;

function getMediaCache(url) {
    const entry = mediaCache.get(url);
    if (!entry) return null;
    if (Date.now() - entry.time > MEDIA_CACHE_TTL) {
        mediaCache.delete(url);
        mediaCacheBytes -= entry.buffer.length;
        return null;
    }
    mediaCache.delete(url);
    mediaCache.set(url, entry);
    return entry.buffer;
}

function setMediaCache(url, buffer) {
    if (buffer.length > MAX_MEDIA_CACHE) return;
    const old = mediaCache.get(url);
    if (old) mediaCacheBytes -= old.buffer.length;
    mediaCache.delete(url);
    while (mediaCache.size && mediaCacheBytes + buffer.length > MAX_MEDIA_CACHE) {
        const firstKey = mediaCache.keys().next().value;
        const first = mediaCache.get(firstKey);
        mediaCache.delete(firstKey);
        mediaCacheBytes -= first.buffer.length;
    }
    mediaCache.set(url, { buffer, time: Date.now() });
    mediaCacheBytes += buffer.length;
}

export function isVideoUrl(url) {
    return VIDEO_RE.test(String(url || ''));
}

async function readMediaLimited(body) {
    if (!body) return Buffer.alloc(0);
    const chunks = [];
    let total = 0;
    for await (const chunk of body) {
        const part = Buffer.from(chunk);
        total += part.length;
        if (total > MAX_MEDIA_DOWNLOAD) {
            throw new Error('Thumbnail video terlalu besar (maksimal 15 MB).');
        }
        chunks.push(part);
    }
    return Buffer.concat(chunks, total);
}

async function loadMedia(rawUrl) {
    const source = String(rawUrl || '').trim();
    const cached = getMediaCache(source);
    if (cached) return cached;

    let target = await assertPublicUrl(source);
    let response;
    for (let hop = 0; hop <= 4; hop++) {
        response = await fetch(target, {
            redirect: 'manual',
            signal: AbortSignal.timeout(20_000),
        });
        if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
            target = await assertPublicUrl(new URL(response.headers.get('location'), target).href);
            continue;
        }
        break;
    }
    if (!response || (response.status >= 300 && response.status < 400)) {
        throw new Error('Terlalu banyak redirect saat mengambil thumbnail.');
    }
    if (!response.ok) throw new Error(`thumb fetch ${response.status}`);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_MEDIA_DOWNLOAD) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Thumbnail video terlalu besar (maksimal 15 MB).');
    }
    const buf = await readMediaLimited(response.body);
    setMediaCache(source, buf);
    return buf;
}

async function thumbContent(url, caption) {
    if (isVideoUrl(url)) {
        return { video: await loadMedia(url), gifPlayback: true, mimetype: 'video/mp4', caption: caption || '' };
    }
    return { image: { url }, caption: caption || '' };
}

export async function sendThumbFromUrl(sock, jid, { caption, quoted, thumbUrl } = {}) {
    const url = thumbUrl || global.thumb;
    let content;
    try {
        content = await thumbContent(url, caption);
    } catch (e) {
        logger.warn(`[menu] thumb video failed, text only: ${e.message}`);
        content = { text: caption || '' };
    }
    return sock.sendMessage(jid, content, quoted ? { quoted } : {});
}

export async function sendCategoryMenu(sock, jid, {
    caption,
    footer,
    quoted,
    sections,
    device,
    thumbUrl,
} = {}) {
    const url = thumbUrl || global.thumb;
    const dev = device || detectDevice(quoted);
    const canList = supportsInteractive(dev);

    if (canList && sections?.length) {
        try {
            await sendNativeList(sock, jid, { caption, footer, quoted, sections, thumbUrl: url });
            return { mode: 'list' };
        } catch (e) {
            logger.warn(`[menu] interactive list failed, text fallback: ${e.message}`);
        }
    }

    await sendThumbFromUrl(sock, jid, { caption, quoted, thumbUrl: url });
    return { mode: 'text' };
}

async function sendNativeList(sock, jid, { caption, footer, quoted, sections, thumbUrl }) {
    const isVid = isVideoUrl(thumbUrl);
    const media = await prepareWAMessageMedia(
        isVid
            ? { video: await loadMedia(thumbUrl), gifPlayback: true, mimetype: 'video/mp4' }
            : { image: { url: thumbUrl } },
        { upload: sock.waUploadToServer },
    );

    const interactive = proto.Message.InteractiveMessage.create({
        body: proto.Message.InteractiveMessage.Body.create({ text: caption || '' }),
        footer: proto.Message.InteractiveMessage.Footer.create({ text: footer || global.botName || '' }),
        header: proto.Message.InteractiveMessage.Header.create({
            title: global.botName || 'Levatain-MD',
            hasMediaAttachment: true,
            ...(isVid ? { videoMessage: media.videoMessage } : { imageMessage: media.imageMessage }),
        }),
        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: [
                proto.Message.InteractiveMessage.NativeFlowMessage.NativeFlowButton.create({
                    name: 'single_select',
                    buttonParamsJson: JSON.stringify({
                        title: 'Select Category',
                        sections,
                    }),
                }),
                proto.Message.InteractiveMessage.NativeFlowMessage.NativeFlowButton.create({
                    name: 'quick_reply',
                    buttonParamsJson: JSON.stringify({
                        display_text: 'All Menu',
                        id: '.allmenu',
                    }),
                }),
            ],
        }),
    });

    const msg = generateWAMessageFromContent(
        jid,
        {
            messageContextInfo: {
                deviceListMetadata: {},
                deviceListMetadataVersion: 2,
            },
            interactiveMessage: interactive,
        },
        { userJid: sock.user?.id, quoted },
    );

    const additionalNodes = buildBizNodes(jid);

    await sock.relayMessage(jid, msg.message, {
        messageId: msg.key.id,
        additionalNodes,
    });
    return msg;
}

export async function sendLangPicker(sock, jid, { quoted, device } = {}) {
    const dev = device || detectDevice(quoted);
    const caption =
        '🌐 *Choose your language / Pilih bahasa*\n\n' +
        'This is used for AI replies.\n' +
        'Ini untuk bahasa balasan AI.\n\n' +
        '_You can change it later with *.lang*_';

    if (supportsInteractive(dev)) {
        try {
            const interactive = proto.Message.InteractiveMessage.create({
                body: proto.Message.InteractiveMessage.Body.create({ text: caption }),
                footer: proto.Message.InteractiveMessage.Footer.create({
                    text: global.botName || 'Levatain-MD',
                }),
                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                    buttons: [
                        proto.Message.InteractiveMessage.NativeFlowMessage.NativeFlowButton.create({
                            name: 'quick_reply',
                            buttonParamsJson: JSON.stringify({
                                display_text: 'English 🇬🇧',
                                id: 'lang_en',
                            }),
                        }),
                        proto.Message.InteractiveMessage.NativeFlowMessage.NativeFlowButton.create({
                            name: 'quick_reply',
                            buttonParamsJson: JSON.stringify({
                                display_text: 'Indonesia 🇮🇩',
                                id: 'lang_id',
                            }),
                        }),
                    ],
                }),
            });

            const msg = generateWAMessageFromContent(
                jid,
                {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2,
                    },
                    interactiveMessage: interactive,
                },
                { userJid: sock.user?.id, quoted },
            );

            const isGroup = jid.endsWith('@g.us');
            const additionalNodes = [
                {
                    tag: 'biz',
                    attrs: {},
                    content: [
                        {
                            tag: 'interactive',
                            attrs: { type: 'native_flow', v: '1' },
                            content: [
                                {
                                    tag: 'native_flow',
                                    attrs: { v: '9', name: 'mixed' },
                                },
                            ],
                        },
                    ],
                },
            ];
            if (!isGroup) {
                additionalNodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
            }

            await sock.relayMessage(jid, msg.message, {
                messageId: msg.key.id,
                additionalNodes,
            });
            return { mode: 'buttons' };
        } catch (e) {
            logger.warn(`[lang-picker] interactive failed: ${e.message}`);
        }
    }

    await sock.sendMessage(
        jid,
        {
            text:
                caption +
                '\n\nReply with:\n• *EN* or *.lang en*\n• *ID* or *.lang id*',
        },
        quoted ? { quoted } : {},
    );
    return { mode: 'text' };
}

function buildBizNodes(jid) {
    const nodes = [
        {
            tag: 'biz',
            attrs: {},
            content: [
                {
                    tag: 'interactive',
                    attrs: { type: 'native_flow', v: '1' },
                    content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
                },
            ],
        },
    ];
    if (!jid.endsWith('@g.us')) nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
    return nodes;
}

const cardThumbCache = new Map();
const MAX_CARD_THUMB_CACHE = 8 * 1024 * 1024;
let cardThumbCacheBytes = 0;

export async function getCardThumb(url, width = 320) {
    const cached = cardThumbCache.get(url);
    if (cached && Date.now() - cached.time < MEDIA_CACHE_TTL) {
        cardThumbCache.delete(url);
        cardThumbCache.set(url, cached);
        return cached.buffer;
    }
    if (cached) {
        cardThumbCache.delete(url);
        cardThumbCacheBytes -= cached.buffer.length;
    }
    const source = await loadMedia(url);
    const jpeg = await runFfmpegTempFile(source, {
        inExt: 'src',
        outExt: 'jpg',
        idPrefix: 'cardthumb',
        configure: command => command
            .frames(1)
            .outputOptions(['-vf', `scale=${width}:-2`, '-q:v', '6']),
    });
    if (jpeg.length <= 2 * 1024 * 1024) {
        const old = cardThumbCache.get(url);
        if (old) cardThumbCacheBytes -= old.buffer.length;
        cardThumbCache.delete(url);
        while (cardThumbCache.size && cardThumbCacheBytes + jpeg.length > MAX_CARD_THUMB_CACHE) {
            const firstKey = cardThumbCache.keys().next().value;
            const first = cardThumbCache.get(firstKey);
            cardThumbCache.delete(firstKey);
            cardThumbCacheBytes -= first.buffer.length;
        }
        cardThumbCache.set(url, { buffer: jpeg, time: Date.now() });
        cardThumbCacheBytes += jpeg.length;
    }
    return jpeg;
}

export async function sendInfoCard(sock, jid, {
    header = {},
    body = '\u200B',
    footer = '',
    buttons = [],
    mentions = [],
    quoted,
    viewOnce = true,
} = {}) {
    const IM = proto.Message.InteractiveMessage;
    const interactive = IM.create({
        header: IM.Header.create({
            hasMediaAttachment: true,
            locationMessage: proto.Message.LocationMessage.create({
                degreesLatitude: 0,
                degreesLongitude: 0,
                name: header.name || '',
                address: header.address || '',
                url: header.url || '',
                jpegThumbnail: header.thumbnail,
            }),
        }),
        body: IM.Body.create({ text: body }),
        footer: IM.Footer.create({ text: footer }),
        nativeFlowMessage: IM.NativeFlowMessage.create({
            buttons: buttons.map(b => IM.NativeFlowMessage.NativeFlowButton.create({
                name: b.name,
                buttonParamsJson: JSON.stringify(b.params ?? {}),
            })),
            messageParamsJson: '{}',
        }),
        contextInfo: proto.ContextInfo.create({ mentionedJid: mentions }),
    });

    const inner = {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: interactive,
    };
    const content = viewOnce ? { viewOnceMessage: { message: inner } } : inner;

    const message = generateWAMessageFromContent(jid, content, { userJid: sock.user?.id, quoted });
    await sock.relayMessage(jid, message.message, {
        messageId: message.key.id,
        additionalNodes: buildBizNodes(jid),
    });
    return message;
}
