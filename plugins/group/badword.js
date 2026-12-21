import { getArgs } from '../../src/util/index.js';
import { saveDb } from '../../src/storage/db.js';
import { plugin } from '../../src/core/plugin.js';
import { msg } from '../../src/wa/messages.js';

export default plugin('badwordlist', 'addbadword', 'delbadword')
    .in('group')
    .desc('Manage custom toxic words for this group (built-in words are always checked)')
    .showAllAliases()
    .adminOnly()
    .groupOnly()
    .ai({
        trigger: 'User asks to view, add, or remove custom toxic words for the group',
        examples: ['badwordlist', 'addbadword kata1, kata2', 'delbadword kata1'],
        args: { words: 'Words separated by commas' }
    })
    .run(async (sock, { body, from, command, gdb, reply }) => {
        const grp = gdb.groups[from];
        if (!grp) return reply(msg('fail.group_data'));
        if (!Array.isArray(grp.badwords)) grp.badwords = [];

        if (command === 'badwordlist') {
            if (!grp.badwords.length) return reply('ℹ️ No custom toxic words yet. Built-in words are always active.');
            const text = grp.badwords.map((word, i) => `${i + 1}. ${word}`).join('\n');
            return reply(`🤬 *Custom toxic words*\n\n${text}`);
        }

        const words = getArgs(body)
            .split(',')
            .map(word => word.trim().toLowerCase())
            .filter(Boolean);
        if (!words.length) return reply('❌ Example: *.addbadword kata1, kata2*');

        if (command === 'addbadword') {
            const added = [];
            for (const word of words) {
                if (grp.badwords.includes(word)) continue;
                grp.badwords.push(word);
                added.push(word);
            }
            if (!added.length) return reply('⚠️ Those words are already on the list.');
            await saveDb();
            return reply(`✅ Added: ${added.join(', ')}`);
        }

        const removed = [];
        for (const word of words) {
            const index = grp.badwords.indexOf(word);
            if (index < 0) continue;
            grp.badwords.splice(index, 1);
            removed.push(word);
        }
        if (!removed.length) return reply('❌ No matching custom word found.');
        await saveDb();
        return reply(`✅ Removed: ${removed.join(', ')}`);
    });
