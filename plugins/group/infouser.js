import { findParticipant, getAbout } from '../../src/wa/index.js';
import { resolveTarget } from '../../src/core/identity.js';
import { sendCard } from '../../src/wa/card.js';
import { plugin } from '../../src/core/plugin.js';

export default plugin('infouser', 'whois', 'userinfo')
    .in('group')
    .desc('View user/member info')
    .prefixOnly()
    .signal('User asks to info member/user', ['infouser @user', 'whois', 'cek profil ini'])
    .run(async (sock, {
        from,
        message,
        mentionedJid,
        participants,
        isGroup,
        primaryId,
        gdb,
        pushname,
        raw,
        reply
    }) => {
        const targetId = resolveTarget({ message, mentionedJid })?.id ?? primaryId;
        const p = isGroup ? findParticipant(participants, targetId) : null;

        const lookupId = p?.phoneNumber || (targetId.includes('@s.whatsapp.net') ? targetId : null) || targetId;
        const userDb = gdb.users?.[targetId] || gdb.users?.[lookupId] || {};

        const about = (await getAbout(sock, lookupId)) || '-';

        const roleLabel =
            p?.admin === 'superadmin'
                ? '👑 Super Admin'
                : p?.admin === 'admin'
                  ? '🛡️ Admin'
                  : isGroup
                    ? '👤 Member'
                    : '-';

        const jidDisplay = p?.phoneNumber || (targetId.includes('@s.whatsapp.net') ? targetId : '-');
        const lidDisplay = p?.lid || (targetId.includes('@lid') ? targetId : userDb.lid || '-');
        const name = userDb.name || pushname || 'User';

        const rows = [
            ['JID', jidDisplay],
            ['LID', lidDisplay],
            ...(isGroup ? [['Role', roleLabel]] : []),
            ['Status/Bio', about],
            ['Bot Chats', String(userDb.hit || 0)],
            ['Warn', String(userDb.warns || 0)],
            [
                'Banned',
                userDb.banned ? `🚫 Yes (${userDb.bannedReason || '-'})` : '✅ No',
                userDb.banned ? 'bad' : 'ok'
            ],
            ['Last Chat', userDb.lastChat ? new Date(userDb.lastChat).toLocaleString('en-US') : '-']
        ];

        await sendCard(sock, from, {
            raw,
            reply,
            title: `👤 ${name}`,
            subtitle: 'User Info',
            rows,
            windowTitle: 'User Info'
        });
    });
