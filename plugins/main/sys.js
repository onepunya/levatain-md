import { getStatus } from '../../src/dashboard/dashboard.js';
import { sendCard } from '../../src/wa/card.js';
import { activeFeatures, featureMap } from '../../src/groups/features.js';
import { plugin } from '../../src/core/plugin.js';
import { config } from '../../src/config.js';

export default plugin('system', 'sys')
    .in('main')
    .desc('View system info')
    .prefixOnly()
    .signal('User asks for bot system status: uptime, RAM, server, totals', ['system', 'sys', 'bot status'])
    .run(async (sock, {
        from,
        raw,
        gdb,
        isGroup,
        reply
    }) => {
        const s = getStatus();

        const events = isGroup
            ? activeFeatures(gdb.groups[from]).join(', ')
            : Object.values(featureMap)
                  .map(f => [f.label, Object.values(gdb.groups).filter(g => g?.[f.key]).length])
                  .filter(([, total]) => total)
                  .map(([label, total]) => `${label} (${total} groups)`)
                  .join(', ');

        const rows = [
            [
                'Status',
                s.connected ? '🟢 Connected' : '🔴 Disconnected',
                s.connected ? 'ok' : 'bad'
            ],
            ['Uptime', s.uptime],
            ['Plugin', s.plugins],
            ['Owner', s.owner],
            ['Total User', s.totalUsers],
            ['Total Groups', s.totalGroups],
            ['Total Command', s.totalCommands],
            ['RAM', `${s.memory} MB (${s.memPct}%)`],
            ['Node', s.server.nodeVer],
            ['Platform', s.server.platform],
            ['Active Events', events || 'None']
        ];

        await sendCard(sock, from, {
            raw,
            reply,
            title: `🤖 ${s.botName}`,
            subtitle: 'System Info',
            rows,
            footer: config.bot.name,
            windowTitle: `${s.botName} — System`
        });
    });
