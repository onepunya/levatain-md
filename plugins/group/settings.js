import { getArgs } from '../../src/util/index.js';
import { saveDb } from '../../src/storage/db.js';
import { plugin } from '../../src/core/plugin.js';
import { msg } from '../../src/wa/messages.js';
import { featureMap } from '../../src/groups/features.js';

export default plugin(
    'setwelcome',
    'setantilink',
    'setantilinkmode',
    'setantilinkwl',
    'setmute',
    'setcaptcha',
    'setautodl',
    'setantispam',
    'setantitagsw',
    'setantitoxic',
    'setantidelete',
    'setanticall',
    'setantiforward',
    'setantimedia',
    'setall',
    'enableall',
    'disableall'
)
    .in('group')
    .desc('Group feature settings (welcome, antilink, antispam, antitoxic, antidelete, anticall, autodl, etc.)')
    .showAllAliases()
    .adminOnly()
    .groupOnly()
    .ai({
        trigger:
            'User asks to enable/disable a group feature like welcome, antilink, antispam, antitoxic, antidelete, anticall, antiforward, antimedia, captcha, autodl, or set antilink mode/whitelist',
        examples: [
            'enable welcome',
            'enable all group features',
            'disable all group features',
            'disable antilink',
            'enable captcha',
            'setantilinkmode warn',
            'setantilinkwl add example.com'
        ],
        args: { toggle: 'on/off' }
    })
    .run(async (sock, { body, from, command, gdb, reply }) => {
        const grp = gdb.groups[from];
        if (!grp) return reply(msg('fail.group_data'));

        const args = getArgs(body).trim();
        const lower = args.toLowerCase();

        if (command === 'setantilinkmode') {
            if (!lower) return reply(`🔗 Antilink mode: *${grp.antilinkMode || 'kick'}*`);
            if (!['kick', 'warn', 'delete'].includes(lower)) {
                return reply('❌ Usage: *.setantilinkmode kick|warn|delete*');
            }
            grp.antilinkMode = lower;
            await saveDb();
            return reply(`✅ Antilink mode: *${lower}*`);
        }

        if (command === 'setantilinkwl') {
            const [sub, ...rest] = lower.split(/\s+/).filter(Boolean);
            const list = Array.isArray(grp.antilinkWhitelist) ? grp.antilinkWhitelist : (grp.antilinkWhitelist = []);
            const action = sub || 'list';

            if (action === 'list') {
                return reply(
                    list.length
                        ? `🔗 *Antilink whitelist:*\n${list.map(d => `• ${d}`).join('\n')}`
                        : 'ℹ️ Antilink whitelist is empty.'
                );
            }

            const domain = rest
                .join(' ')
                .replace(/^https?:\/\//, '')
                .replace(/^www\./, '')
                .replace(/\/.*$/, '');
            if (!domain) return reply('❌ Example: *.setantilinkwl add example.com*');

            if (action === 'add') {
                if (!list.includes(domain)) list.push(domain);
                await saveDb();
                return reply(`✅ Added to whitelist: *${domain}*`);
            }

            if (action === 'del' || action === 'remove') {
                const index = list.indexOf(domain);
                if (index < 0) return reply(`❌ Not in whitelist: *${domain}*`);
                list.splice(index, 1);
                await saveDb();
                return reply(`✅ Removed from whitelist: *${domain}*`);
            }

            return reply('❌ Usage: *.setantilinkwl add|del|list [domain]*');
        }

        if (['setall', 'enableall', 'disableall'].includes(command)) {
            const off = command === 'disableall' || ['off', 'nonaktif', 'mati', '0', 'disable', 'false'].includes(lower);
            for (const { key } of Object.values(featureMap)) {
                if (off) grp[key] = false;
                else if (!['mute', 'captcha'].includes(key)) grp[key] = true;
            }
            await saveDb();
            if (off) return reply('❌ All group features are now *Inactive*.');
            const list = Object.values(featureMap)
                .filter(f => grp[f.key])
                .map(f => `• ${f.label}`)
                .join('\n');
            return reply(`✅ *All group features are now Active:*\n${list}\n\n_Mute group and captcha stay unchanged. Use .setmute on or .setcaptcha on if you need them._`);
        }

        const feature = featureMap[command];
        if (!feature) return;

        const turnOn = ['on', 'aktif', 'nyala', '1', 'enable', 'true'].includes(lower);
        const turnOff = ['off', 'nonaktif', 'mati', '0', 'disable', 'false'].includes(lower);

        if (!turnOn && !turnOff) {
            grp[feature.key] = !grp[feature.key];
        } else {
            grp[feature.key] = turnOn;
        }

        await saveDb();
        const status = grp[feature.key] ? '✅ Active' : '❌ Inactive';
        await reply(`${feature.label}: *${status}*`);
    });
