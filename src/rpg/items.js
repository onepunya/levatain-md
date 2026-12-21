export const SLOTS = ['weapon', 'armor', 'accessory'];

export const RARITY = {
    common: { en: 'Common', id: 'Biasa', color: '⬜' },
    uncommon: { en: 'Uncommon', id: 'Tidak Biasa', color: '🟩' },
    rare: { en: 'Rare', id: 'Langka', color: '🟦' },
    epic: { en: 'Epic', id: 'Epik', color: '🟪' }
};

export const ITEMS = {
    wooden_sword: {
        id: 'wooden_sword',
        emoji: '🗡️',
        name: { en: 'Wooden Sword', id: 'Pedang Kayu' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'common',
        reqLevel: 1,
        stats: { str: 3, dex: 1 },
        sell: 20,
        dropFrom: ['slime', 'wolf'],
        dropChance: 0.18
    },
    iron_sword: {
        id: 'iron_sword',
        emoji: '⚔️',
        name: { en: 'Iron Sword', id: 'Pedang Besi' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'uncommon',
        reqLevel: 5,
        stats: { str: 8, dex: 2 },
        sell: 80,
        dropFrom: ['goblin', 'skeleton'],
        dropChance: 0.12
    },
    steel_blade: {
        id: 'steel_blade',
        emoji: '🔪',
        name: { en: 'Steel Blade', id: 'Bilah Baja' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'rare',
        reqLevel: 15,
        stats: { str: 15, dex: 4, crt: 2 },
        sell: 250,
        dropFrom: ['orc', 'skeleton'],
        dropChance: 0.08
    },
    dragon_fang: {
        id: 'dragon_fang',
        emoji: '🐲',
        name: { en: 'Dragon Fang', id: 'Taring Naga' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'epic',
        reqLevel: 40,
        stats: { str: 28, dex: 8, crt: 5 },
        sell: 800,
        dropFrom: ['wyvern', 'demon', 'dragon'],
        dropChance: 0.05
    },
    apprentice_staff: {
        id: 'apprentice_staff',
        emoji: '🪄',
        name: { en: 'Apprentice Staff', id: 'Tongkat Pemula' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'common',
        reqLevel: 1,
        stats: { int: 4, dex: 1 },
        sell: 20,
        dropFrom: ['slime', 'wolf'],
        dropChance: 0.15
    },
    arcane_rod: {
        id: 'arcane_rod',
        emoji: '🔮',
        name: { en: 'Arcane Rod', id: 'Tongkat Arkana' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'rare',
        reqLevel: 12,
        stats: { int: 14, dex: 3 },
        sell: 220,
        dropFrom: ['goblin', 'skeleton', 'orc'],
        dropChance: 0.09
    },
    hunter_bow: {
        id: 'hunter_bow',
        emoji: '🏹',
        name: { en: 'Hunter Bow', id: 'Busur Pemburu' },
        type: 'equipment',
        slot: 'weapon',
        rarity: 'uncommon',
        reqLevel: 4,
        stats: { agi: 6, dex: 5, crt: 2 },
        sell: 70,
        dropFrom: ['wolf', 'goblin'],
        dropChance: 0.12
    },
    leather_vest: {
        id: 'leather_vest',
        emoji: '🥋',
        name: { en: 'Leather Vest', id: 'Rompi Kulit' },
        type: 'equipment',
        slot: 'armor',
        rarity: 'common',
        reqLevel: 1,
        stats: { vit: 4, agi: 1 },
        sell: 25,
        dropFrom: ['slime', 'wolf'],
        dropChance: 0.16
    },
    chain_mail: {
        id: 'chain_mail',
        emoji: '🛡️',
        name: { en: 'Chain Mail', id: 'Baju Rantai' },
        type: 'equipment',
        slot: 'armor',
        rarity: 'uncommon',
        reqLevel: 8,
        stats: { vit: 10, str: 2 },
        sell: 100,
        dropFrom: ['goblin', 'skeleton'],
        dropChance: 0.11
    },
    knight_plate: {
        id: 'knight_plate',
        emoji: '🧱',
        name: { en: 'Knight Plate', id: 'Zirah Ksatria' },
        type: 'equipment',
        slot: 'armor',
        rarity: 'rare',
        reqLevel: 18,
        stats: { vit: 18, str: 4 },
        sell: 300,
        dropFrom: ['orc', 'wyvern'],
        dropChance: 0.07
    },
    shadow_cloak: {
        id: 'shadow_cloak',
        emoji: '🧥',
        name: { en: 'Shadow Cloak', id: 'Jubah Bayangan' },
        type: 'equipment',
        slot: 'armor',
        rarity: 'epic',
        reqLevel: 35,
        stats: { vit: 12, agi: 10, crt: 4 },
        sell: 700,
        dropFrom: ['demon', 'dragon', 'wyvern'],
        dropChance: 0.05
    },
    copper_ring: {
        id: 'copper_ring',
        emoji: '💍',
        name: { en: 'Copper Ring', id: 'Cincin Tembaga' },
        type: 'equipment',
        slot: 'accessory',
        rarity: 'common',
        reqLevel: 1,
        stats: { crt: 2, dex: 1 },
        sell: 15,
        dropFrom: ['slime', 'wolf', 'goblin'],
        dropChance: 0.14
    },
    power_amulet: {
        id: 'power_amulet',
        emoji: '📿',
        name: { en: 'Power Amulet', id: 'Amulet Kekuatan' },
        type: 'equipment',
        slot: 'accessory',
        rarity: 'uncommon',
        reqLevel: 6,
        stats: { str: 4, int: 4 },
        sell: 90,
        dropFrom: ['goblin', 'skeleton'],
        dropChance: 0.1
    },
    crit_charm: {
        id: 'crit_charm',
        emoji: '✨',
        name: { en: 'Crit Charm', id: 'Charm Critical' },
        type: 'equipment',
        slot: 'accessory',
        rarity: 'rare',
        reqLevel: 14,
        stats: { crt: 8, agi: 3 },
        sell: 280,
        dropFrom: ['orc', 'skeleton', 'wyvern'],
        dropChance: 0.07
    },
    aether_crystal: {
        id: 'aether_crystal',
        emoji: '💎',
        name: { en: 'Aether Crystal', id: 'Kristal Aether' },
        type: 'material',
        slot: null,
        rarity: 'uncommon',
        reqLevel: 1,
        stats: {},
        sell: 40,
        dropFrom: ['wolf', 'goblin', 'skeleton', 'orc', 'wyvern', 'demon', 'dragon'],
        dropChance: 0.2
    }
};

export const ITEM_LIST = Object.keys(ITEMS);
export const MAX_INVENTORY = 24;

export function getItem(id) {
    return ITEMS[id] || null;
}

export function rollDrops(monsterId) {
    const drops = [];
    for (const id of ITEM_LIST) {
        const item = ITEMS[id];
        if (!item.dropFrom?.includes(monsterId)) continue;
        if (Math.random() < (item.dropChance || 0)) {
            drops.push(id);
        }
    }
    return drops;
}
