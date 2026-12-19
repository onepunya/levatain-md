import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET_DIR = fileURLToPath(new URL('../../assets/jj/', import.meta.url));
const TEMPLATES_PATH = path.join(ASSET_DIR, 'templates.json');

let cache = null;

const toTimeline = (segments) => (duration, _grid) => {
    const list = Array.isArray(segments) ? segments : [];
    const max = Number(duration) || Infinity;
    return list
        .filter(s => s && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
        .map(s => ({
            slot: Math.max(0, Math.floor(Number(s.slot) || 0)),
            start: Math.max(0, Number(s.start)),
            end: Math.min(max, Number(s.end)),
            motion: s.motion || 'zoomIn',
            inFx: s.inFx || null,
            outFx: s.outFx || null,
            flash: !!s.flash,
            bw: !!s.bw,
            soft: s.soft !== false
        }))
        .filter(s => s.end > s.start);
};

const hydrate = (raw) => {
    if (!raw || !raw.id) return null;
    const segments = Array.isArray(raw.segments) ? raw.segments : (Array.isArray(raw.timeline) ? raw.timeline : []);
    return {
        id: String(raw.id),
        name: String(raw.name || raw.id),
        desc: String(raw.desc || 'custom template'),
        slots: Math.max(1, Math.floor(Number(raw.slots) || 1)),
        audio: String(raw.audio || `${raw.id}.m4a`),
        duration: Number(raw.duration) || 0,
        grid: {
            period: Number(raw.grid?.period) || 0.5,
            phase: Number(raw.grid?.phase) || 0
        },
        segments,
        timeline: toTimeline(segments)
    };
};

const readDisk = async () => {
    try {
        const text = await fs.readFile(TEMPLATES_PATH, 'utf8');
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : (Array.isArray(data?.templates) ? data.templates : []);
        return list.map(hydrate).filter(Boolean);
    } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
};

const writeDisk = async (list) => {
    const payload = list.map(t => ({
        id: t.id,
        name: t.name,
        desc: t.desc,
        slots: t.slots,
        audio: t.audio,
        duration: t.duration,
        grid: t.grid,
        segments: t.segments
    }));
    await fs.mkdir(ASSET_DIR, { recursive: true });
    await fs.writeFile(TEMPLATES_PATH, JSON.stringify(payload, null, 2));
};

export const loadTemplates = async (force = false) => {
    if (!force && cache) return cache;
    cache = await readDisk();
    return cache;
};

export const getTemplates = () => cache || [];

export const findTemplate = (input) => {
    const list = getTemplates();
    const key = String(input || '').trim().toLowerCase();
    if (!key) return null;
    if (/^\d+$/.test(key)) return list[Number(key) - 1] || null;
    return list.find(t => t.id === key || t.name.toLowerCase() === key) || null;
};

const syncExport = (list) => {
    JJ_TEMPLATES.length = 0;
    for (const t of list) JJ_TEMPLATES.push(t);
};

export const saveTemplate = async (template) => {
    const item = hydrate(template);
    if (!item) throw new Error('Invalid template.');
    const list = await loadTemplates(true);
    const idx = list.findIndex(t => t.id === item.id);
    if (idx >= 0) list[idx] = item;
    else list.push(item);
    await writeDisk(list);
    cache = list;
    syncExport(list);
    return item;
};

export const removeTemplate = async (id) => {
    const list = await loadTemplates(true);
    const next = list.filter(t => t.id !== id);
    if (next.length === list.length) return false;
    await writeDisk(next);
    cache = next;
    syncExport(next);
    return true;
};

export const ensureTemplatesLoaded = async () => {
    const list = await loadTemplates();
    syncExport(list);
    return list;
};

// Back-compat mutable array (kept in sync with cache)
export const JJ_TEMPLATES = [];

loadTemplates().then(syncExport).catch(() => {});
