import { renderJj } from '../../src/media/jj.js';
import { getTemplates, findTemplate, ensureTemplatesLoaded } from '../../src/media/jjTemplates.js';
import { downloadMedia, getArgs, getExtFromMime } from '../../src/util/index.js';
import { msg, startSession, updateSession, endSession } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';

const SESSION_TIMEOUT = 5 * 60_000;

const menuText = () => {
    const list = getTemplates();
    if (!list.length) {
        return msg('jj.menu_empty');
    }
    return msg('jj.menu', {
        list: list.map((t, i) => `${i + 1}. *${t.name}* (${t.slots} photo/video)\n    ${t.desc}`).join('\n')
    });
};

const isVisual = raw => !!(raw?.message?.imageMessage || raw?.message?.videoMessage);

const enqueue = (session, ctx, task) => {
    session.queue = (session.queue || Promise.resolve())
        .then(task)
        .catch(e => ctx.reply(msg('fail.generic', { msg: e.message })).catch(() => {}));
};

const choose = async (ctx, template) => {
    updateSession(ctx.primaryId, { template, step: 'media' });
    await ctx.reply(msg('jj.ask_media_first', { name: template.name, total: template.slots }));
};

const takeVisual = async (ctx, session) => {
    const visual = await downloadMedia(ctx.raw, null, ['image', 'video']);
    if (!visual) return;

    const { template } = session;
    session.media.push({ buffer: visual.buffer, type: visual.type, ext: getExtFromMime(visual.mimetype) });
    updateSession(ctx.primaryId, {});

    if (session.media.length < template.slots) {
        return ctx.reply(
            msg('jj.media_ok', {
                n: session.media.length,
                total: template.slots,
                next: session.media.length + 1
            })
        );
    }

    updateSession(ctx.primaryId, { step: 'render' });
    await ctx.reply(msg('jj.rendering'));

    try {
        const result = await renderJj({ template, media: session.media });
        endSession(ctx.primaryId);
        await ctx.reply({
            video: result.buffer,
            mimetype: 'video/mp4',
            caption: msg('jj.done', { name: template.name })
        });
    } catch (e) {
        endSession(ctx.primaryId);
        await ctx.reply(msg('fail.generic', { msg: e.message }));
    }
};

const handleInput = async (sock, body, ctx, session) => {
    if (ctx.from !== session.from) return false;
    const visual = isVisual(ctx.raw);
    const text = String(body || '').trim();

    if (session.step === 'pick') {
        if (visual) return false;
        const template = findTemplate(text);
        if (template) {
            await choose(ctx, template);
            return true;
        }
        if (/^\d+$/.test(text)) {
            await ctx.reply(msg('jj.bad_template'));
            return true;
        }
        return false;
    }

    if (session.step === 'media') {
        if (!visual) return false;
        enqueue(session, ctx, () => takeVisual(ctx, session));
        return true;
    }

    return visual;
};

export default plugin('jj', 'jedagjedug')
    .in('tools')
    .desc('Make a JJ video from a template: send the photos/videos step by step')
    .prefixOnly()
    .signal('User wants to make a jedag jedug (JJ) short video from photos or videos', [
        'bikin video jj',
        'jj template'
    ])
    .run(async (sock, { body, from, primaryId, reply }) => {
        await ensureTemplatesLoaded();
        const args = String(getArgs(body) || '').trim();
        const template = args ? findTemplate(args) : null;
        if (args && !template) return reply(msg('jj.bad_template'));

        const session = startSession(
            primaryId,
            {
                type: 'jj',
                from,
                template,
                step: 'pick',
                media: [],
                queue: null
            },
            {
                timeout: SESSION_TIMEOUT,
                onInput: handleInput,
                onTimeout: async expired => {
                    if (expired.step === 'render') return;
                    await sock.sendMessage(from, { text: msg('jj.timeout') });
                }
            }
        );

        const list = getTemplates();
        const only = list.length === 1 ? list[0] : null;
        const chosen = template || only;
        if (chosen) return choose({ primaryId, reply }, chosen);
        return reply(menuText());
    });
