import { getStatus } from '../../src/dashboard/dashboard.js';
import { sendInlineWebUI, renderInfoCard, htmlEscape } from '../../src/wa/index.js';
import { plugin } from '../../src/core/plugin.js';
import { config } from '../../src/config.js';

export default plugin('infobot')
    .in('main')
    .desc('View bot info')
    .prefixOnly()
    .signal('User asks to info bot', ['infobot', 'info bot'])
    .run(async (sock, { from }) => {
        const s = getStatus();

        const rows = [
            ['Status', s.connected ? '<span class="ok">🟢 Connected</span>' : '<span class="bad">🔴 Disconnected</span>'],
            ['Uptime', htmlEscape(s.uptime)],
            ['Plugin', String(s.plugins)],
            ['Owner', htmlEscape(s.owner)],
            ['Total User', String(s.totalUsers)],
            ['Total Groups', String(s.totalGroups)],
            ['Total Command', String(s.totalCommands)],
            ['RAM', `${htmlEscape(s.memory)} MB (${htmlEscape(s.memPct)}%)`],
            ['Node', htmlEscape(s.server.nodeVer)],
            ['Platform', htmlEscape(s.server.platform)],
        ];

        const html = renderInfoCard({
            title: `🤖 ${s.botName}`,
            subtitle: 'Bot Info',
            rows,
            footer: config.bot.name,
        });

        await sendInlineWebUI(sock, from, html, `${s.botName} — Info`);
    });
