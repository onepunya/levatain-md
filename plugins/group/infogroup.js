import { msg } from '../../src/wa/index.js';
import { sendCard } from '../../src/wa/card.js';
import { activeFeatures } from '../../src/groups/features.js';
import { plugin } from '../../src/core/plugin.js';

export default plugin('infogroup', 'ginfo')
    .in('group')
    .desc('View group info')
    .prefixOnly()
    .groupOnly()
    .signal('User asks to info group', ['infogroup', 'ginfo', 'info group'])
    .run(async (sock, {
        from,
        raw,
        gdb,
        groupMetadata,
        admins,
        participants,
        reply
    }) => {
        if (!groupMetadata) return reply(msg('fail.group'));

        const created = groupMetadata.creation
            ? new Date(groupMetadata.creation * 1000).toLocaleDateString('en-US')
            : '-';

        const ephemeral = groupMetadata.ephemeralDuration
            ? `${Math.round(groupMetadata.ephemeralDuration / 3600)} hours`
            : 'Disabled';

        const rows = [
            ['ID', from],
            ['Created', created],
            ['Member', String(participants.length)],
            ['Admin', String(admins.length)],
            ['Send Messages', groupMetadata.announce ? '🔒 Only Admin' : '🔓 All Members'],
            ['Edit Info', groupMetadata.restrict ? '🔒 Only Admin' : '🔓 All Members'],
            ['Add Members', groupMetadata.memberAddMode === false ? '🔒 Only Admin' : '🔓 All Members'],
            ['View Once Duration', ephemeral],
            ...(groupMetadata.isCommunity ? [['Community', '✅ Yes']] : []),
            ['Active Events', activeFeatures(gdb.groups[from]).join(', ') || 'None']
        ];

        await sendCard(sock, from, {
            raw,
            reply,
            title: `📋 ${groupMetadata.subject || 'Group'}`,
            subtitle: groupMetadata.desc ? groupMetadata.desc.slice(0, 140) : 'Group Info',
            rows,
            windowTitle: 'Group Info'
        });
    });
