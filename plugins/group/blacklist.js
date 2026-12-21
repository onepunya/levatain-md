import { getArgs } from '../../src/util/index.js';
import { saveDb } from '../../src/storage/db.js';
import { plugin } from '../../src/core/plugin.js';
import { msg } from '../../src/wa/messages.js';

export default plugin('blacklist', 'addblacklist', 'delblacklist')
    .in('group')
    .desc('Manage numbers blocked from joining this group (auto-kick on join)')
    .showAllAliases()
    .adminOnly()
    .groupOnly()
    .ai({
        trigger: 'User asks to view, add, or remove the group join blacklist',
        examples: ['blacklist', 'addblacklist 6281234567890', 'delblacklist 6281234567890'],
        args: { number: 'Phone number' }
    })
    .run(async (sock, { body, from, command, gdb, reply }) => {
        const grp = gdb.groups[from];
        if (!grp) return reply(msg('fail.group_data'));
        if (!Array.isArray(grp.blacklist)) grp.blacklist = [];

        if (command === 'blacklist') {
            if (!grp.blacklist.length) return reply('ℹ️ Join blacklist is empty.');
            const text = grp.blacklist.map((num, i) => `${i + 1}. ${num}`).join('\n');
            return reply(`🚫 *Join blacklist*\n\n${text}`);
        }

        const digits = getArgs(body).replace(/\D/g, '');
        if (!digits) return reply('❌ Example: *.addblacklist 6281234567890*');

        if (command === 'addblacklist') {
            if (grp.blacklist.includes(digits)) return reply(`⚠️ ${digits} is already on the blacklist.`);
            grp.blacklist.push(digits);
            await saveDb();
            return reply(`✅ Added to join blacklist: ${digits}`);
        }

        const index = grp.blacklist.indexOf(digits);
        if (index < 0) return reply(`❌ ${digits} is not on the blacklist.`);
        grp.blacklist.splice(index, 1);
        await saveDb();
        return reply(`✅ Removed from join blacklist: ${digits}`);
    });
