import { detectDevice } from './device.js';
import { sendInlineWebUI } from './rich-messages.js';
import { htmlEscape, renderInfoCard } from './webui-templates.js';

export const isIos = raw => detectDevice(raw) === 'ios';

export async function sendCard(
    sock,
    jid,
    {
        raw,
        reply,
        title,
        subtitle = '',
        rows = [],
        footer = '',
        windowTitle = title
    }
) {
    if (isIos(raw)) {
        const lines = rows.map(([label, value]) => `• *${label}:* ${value}`);
        return reply([`*${title}*`, subtitle, '', ...lines, footer && `\n_${footer}_`].filter((l, i) => l || i === 2).join('\n'));
    }

    const html = renderInfoCard({
        title,
        subtitle,
        rows: rows.map(([label, value, cls]) => [
            label,
            cls ? `<span class="${cls}">${htmlEscape(String(value))}</span>` : htmlEscape(String(value))
        ]),
        footer
    });

    return sendInlineWebUI(sock, jid, html, windowTitle);
}
