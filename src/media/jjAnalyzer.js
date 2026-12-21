import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectBeats, normalizeGrid } from './jjBeat.js';
import { saveTemplate } from './jjTemplates.js';
import { config } from '../config.js';

const ASSET_DIR = fileURLToPath(new URL('../../assets/jj/', import.meta.url));
const SAMPLE_FPS = 8;

const run = (command, args, opts = {}) =>
    new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => {
            stdout += chunk;
        });
        child.stderr.on('data', chunk => {
            stderr = (stderr + chunk).slice(-10000);
        });
        child.on('error', reject);
        child.on('close', code => {
            if (code === 0) return resolve({ stdout, stderr });
            const err = new Error(`${command} exited ${code}`);
            err.code = code;
            err.stderr = stderr;
            err.stdout = stdout;
            reject(err);
        });
    });

const probeDuration = async file => {
    const { stdout } = await run('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        file
    ]);
    const value = Number(stdout.trim());
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid media duration.');
    return value;
};

const probeSize = async file => {
    const { stdout } = await run('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=p=0:s=x',
        file
    ]);
    const [w, h] = stdout.trim().split('x').map(Number);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { w: 240, h: 135 };
    return { w, h };
};

const slugify = name =>
    String(name || 'jj')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || `jj-${Date.now()}`;

const median = arr => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const mean = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

/** Bhattacharyya distance between two normalized histograms (0 = same, 1 = different). */
const bhattacharyya = (a, b) => {
    let sum = 0;
    for (let i = 0; i < a.length; i += 1) sum += Math.sqrt(a[i] * b[i]);
    return Math.sqrt(Math.max(0, 1 - sum));
};

const extractFrames = async (videoPath, dir, duration, size, fps = SAMPLE_FPS) => {
    const pattern = path.join(dir, 'f_%05d.png');
    await run('ffmpeg', [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-t',
        String(duration),
        '-i',
        videoPath,
        '-vf',
        `fps=${fps},scale=${size.w}:${size.h}:force_original_aspect_ratio=increase,crop=${size.w}:${size.h}`,
        '-q:v',
        '3',
        pattern
    ]);
    const files = (await fs.readdir(dir)).filter(n => /^f_\d+\.png$/.test(n)).sort();
    return files.map((n, i) => ({ file: path.join(dir, n), t: i / fps }));
};

/** Hard scene-change timestamps from ffmpeg (hints only, each is verified later). */
const detectScenesFfmpeg = async (videoPath, duration) => {
    const args = [
        '-hide_banner',
        '-nostats',
        '-t',
        String(duration),
        '-i',
        videoPath,
        '-vf',
        "select='gt(scene\\,0.32)',showinfo",
        '-an',
        '-f',
        'null',
        '-'
    ];
    let text = '';
    try {
        const r = await run('ffmpeg', args);
        text = `${r.stdout}\n${r.stderr}`;
    } catch (e) {
        text = `${e.stdout || ''}\n${e.stderr || ''}`;
    }
    const times = [];
    const re = /pts_time:([0-9.]+)/g;
    let m;
    while ((m = re.exec(text))) {
        const t = Number(m[1]);
        if (Number.isFinite(t) && t > 0.2 && t < duration - 0.2) times.push(Number(t.toFixed(3)));
    }
    return [...new Set(times)].sort((a, b) => a - b);
};

/**
 * Per-frame features without native modules: sharp decodes each PNG,
 * then plain JS computes profiles, histogram, motion energy and edge density.
 */
const extractFrameFeatures = async frames => {
    const sharp = (await import('sharp')).default;
    const feats = [];
    let prevGray = null;
    let prevHist = null;
    let prevBright = null;

    for (const frame of frames) {
        const { data, info } = await sharp(frame.file).removeAlpha().raw().toBuffer({ resolveWithObject: true });

        const w = info.width;
        const h = info.height;
        const n = w * h;
        const gray = new Uint8Array(n);
        const hist = new Float64Array(48);
        let brightSum = 0;
        let satSum = 0;

        for (let i = 0, p = 0; i < n; i += 1, p += 3) {
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];
            const y = (r * 299 + g * 587 + b * 114) / 1000;
            gray[i] = y;
            brightSum += y;
            hist[Math.min(47, ((y * 48) / 256) | 0)] += 1;
            satSum += Math.max(r, g, b) - Math.min(r, g, b);
        }
        const bright = brightSum / n;
        const sat = satSum / n;
        for (let i = 0; i < 48; i += 1) hist[i] /= n;

        // column / row brightness profiles for shift + scale estimation
        const col = new Float64Array(w);
        const row = new Float64Array(h);
        for (let y = 0; y < h; y += 1) {
            const off = y * w;
            let rowSum = 0;
            for (let x = 0; x < w; x += 1) {
                const v = gray[off + x];
                col[x] += v;
                rowSum += v;
            }
            row[y] = rowSum / w;
        }
        for (let x = 0; x < w; x += 1) col[x] /= h;

        // edge density (mean gradient)
        let edgeSum = 0;
        let edgeCount = 0;
        for (let y = 1; y < h; y += 1) {
            const off = y * w;
            const up = off - w;
            for (let x = 1; x < w; x += 1) {
                const c = gray[off + x];
                edgeSum += Math.abs(c - gray[off + x - 1]) + Math.abs(c - gray[up + x]);
                edgeCount += 1;
            }
        }
        const edgeDensity = edgeCount ? edgeSum / (edgeCount * 2 * 255) : 0;

        let motAll = 0;
        let motL = 0;
        let motC = 0;
        let motR = 0;
        let motBorder = 0;
        let motCenter = 0;
        if (prevGray) {
            const third = Math.max(1, Math.floor(w / 3));
            const band = Math.max(2, Math.floor(h * 0.06));
            let lSum = 0;
            let lCnt = 0;
            let cSum = 0;
            let cCnt = 0;
            let rSum = 0;
            let rCnt = 0;
            let bSum = 0;
            let bCnt = 0;
            let mSum = 0;
            let mCnt = 0;
            let allSum = 0;
            for (let y = 0; y < h; y += 1) {
                const off = y * w;
                const borderRow = y < band || y >= h - band;
                for (let x = 0; x < w; x += 1) {
                    const d = Math.abs(gray[off + x] - prevGray[off + x]);
                    allSum += d;
                    if (x < third) {
                        lSum += d;
                        lCnt += 1;
                    } else if (x < third * 2) {
                        cSum += d;
                        cCnt += 1;
                    } else {
                        rSum += d;
                        rCnt += 1;
                    }
                    if (borderRow) {
                        bSum += d;
                        bCnt += 1;
                    } else {
                        mSum += d;
                        mCnt += 1;
                    }
                }
            }
            motAll = allSum / n;
            motL = lCnt ? lSum / lCnt : 0;
            motC = cCnt ? cSum / cCnt : 0;
            motR = rCnt ? rSum / rCnt : 0;
            motBorder = bCnt ? bSum / bCnt : 0;
            motCenter = mCnt ? mSum / mCnt : 0;
        }

        // dark vertical bars (column means far below the median column)
        const colMed = median([...col]);
        let darkCols = 0;
        for (let x = 0; x < w; x += 1) {
            if (col[x] < colMed * 0.45 && col[x] < 50) darkCols += 1;
        }
        const barScore = darkCols / w;

        const histDiff = prevHist ? bhattacharyya(prevHist, hist) : 0;
        const brightDelta = prevBright != null ? bright - prevBright : 0;

        feats.push({
            t: frame.t,
            bright,
            sat,
            hist,
            col,
            row,
            histDiff,
            motAll,
            motL,
            motC,
            motR,
            motBorder,
            motCenter,
            brightDelta,
            barScore,
            edgeDensity
        });

        prevGray = gray;
        prevHist = hist;
        prevBright = bright;
    }

    return feats;
};

/**
 * Genuine shot cuts only. Periodic beat flashes / zoom pulses keep the same
 * underlying photo, so a candidate is discarded when the content returns to
 * the previous shot shortly after (histogram falls back to the pre-cut frame).
 */
const detectCuts = (feats, duration, hintCuts = []) => {
    const N = feats.length;
    if (N < 3) return [0, Number(duration.toFixed(3))];

    const diffs = feats.slice(1).map(f => f.histDiff);
    const mots = feats.slice(1).map(f => f.motAll);
    const hMed = median(diffs);
    const mMot = median(mots);
    const hThr = Math.max(0.22, hMed * 2.4);
    const mThr = Math.max(6, mMot * 2.4);

    const returnsToPrev = i => {
        const prev = feats[i - 1];
        if (!prev) return false;
        for (let k = 1; k <= 4 && i + k < N; k += 1) {
            const f = feats[i + k];
            if (f.t - feats[i].t > 0.66) break;
            if (bhattacharyya(prev.hist, f.hist) < 0.16) return true;
        }
        return false;
    };

    const scoreOf = f => f.histDiff * Math.sqrt(Math.max(1, f.motAll));
    const candidates = [];

    for (let i = 1; i < N; i += 1) {
        const f = feats[i];
        if (f.t < 0.2 || f.t > duration - 0.2) continue;
        const histCut = f.histDiff >= hThr && f.motAll >= mThr;
        const pixCut = f.motAll >= Math.max(12, mMot * 3.6) && f.histDiff >= Math.max(0.1, hMed * 1.8);
        if (!histCut && !pixCut) continue;
        if (returnsToPrev(i)) continue;
        candidates.push({ t: f.t, score: scoreOf(f) });
    }

    for (const hint of hintCuts) {
        if (hint < 0.2 || hint > duration - 0.2) continue;
        let bestI = -1;
        let bestD = 0.25;
        for (let i = 1; i < N; i += 1) {
            const d = Math.abs(feats[i].t - hint);
            if (d < bestD) {
                bestD = d;
                bestI = i;
            }
        }
        if (bestI < 0) continue;
        const f = feats[bestI];
        const supported = f.histDiff >= Math.max(0.12, hMed * 1.5) || f.motAll >= Math.max(6, mMot * 1.8);
        if (!supported || returnsToPrev(bestI)) continue;
        candidates.push({ t: f.t, score: scoreOf(f) });
    }

    candidates.sort((a, b) => a.t - b.t);
    const MERGE = 0.4;
    const merged = [];
    for (const c of candidates) {
        const last = merged[merged.length - 1];
        if (last && c.t - last.t < MERGE) {
            if (c.score > last.score) merged[merged.length - 1] = c;
        } else {
            merged.push(c);
        }
    }

    const MIN_SHOT = 0.4;
    const cuts = [0];
    for (const c of merged) {
        if (c.t - cuts[cuts.length - 1] < MIN_SHOT) continue;
        if (duration - c.t < 0.35) continue;
        cuts.push(Number(c.t.toFixed(3)));
    }
    cuts.push(Number(duration.toFixed(3)));
    return cuts;
};

/** Best alignment between two 1D brightness profiles: content shift (px) and scale. */
const alignProfiles = (prevRaw, currRaw) => {
    const n = prevRaw.length;
    let pMean = 0;
    let cMean = 0;
    for (let i = 0; i < n; i += 1) {
        pMean += prevRaw[i];
        cMean += currRaw[i];
    }
    pMean /= n;
    cMean /= n;
    const prev = new Float64Array(n);
    const curr = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
        prev[i] = prevRaw[i] - pMean;
        curr[i] = currRaw[i] - cMean;
    }

    const scales = [0.98, 0.985, 0.99, 0.995, 1, 1.005, 1.01, 1.015, 1.02];
    const maxShift = Math.max(2, Math.round(n * 0.09));
    const c = (n - 1) / 2;
    const scaled = new Float64Array(n);
    let best = { corr: -2, scale: 1, shift: 0 };

    for (const s of scales) {
        for (let p = 0; p < n; p += 1) {
            const idx = c + s * (p - c);
            const i0 = Math.floor(idx);
            const f = idx - i0;
            const a = curr[Math.min(n - 1, Math.max(0, i0))];
            const b = curr[Math.min(n - 1, Math.max(0, i0 + 1))];
            scaled[p] = a + (b - a) * f;
        }
        for (let sh = -maxShift; sh <= maxShift; sh += 1) {
            const from = Math.max(0, -sh);
            const to = Math.min(n, n - sh);
            if (to - from < n * 0.6) continue;
            let dot = 0;
            let ep = 0;
            let ec = 0;
            for (let p = from; p < to; p += 1) {
                const a = prev[p];
                const b = scaled[p + sh];
                dot += a * b;
                ep += a * a;
                ec += b * b;
            }
            if (ep < 1e-6 || ec < 1e-6) continue;
            const corr = dot / Math.sqrt(ep * ec);
            if (corr > best.corr) best = { corr, scale: s, shift: sh };
        }
    }
    return best;
};

const runsOf = (steps, dead = 0.45) => {
    let runs = 0;
    let last = 0;
    for (const v of steps) {
        if (Math.abs(v) < dead) continue;
        const sign = Math.sign(v);
        if (sign !== last) {
            runs += 1;
            last = sign;
        }
    }
    return runs;
};

const positionStats = steps => {
    const pos = [0];
    for (const v of steps) pos.push(pos[pos.length - 1] + v);
    const avg = mean(pos);
    const centered = pos.map(p => p - avg);
    const peak = Math.max(...centered.map(Math.abs), 0);
    const path = steps.reduce((s, v) => s + Math.abs(v), 0);
    const net = pos[pos.length - 1] - pos[0];
    return { peak, path, net };
};

const staticMotion = () => ({ motion: 'none', axis: 'x', swayPeriod: 0, swayAmp: 0 });

/** Dominant oscillation period from the autocorrelation of the per-pair shifts. */
const periodFromAutocorr = (steps, dt) => {
    const n = steps.length;
    if (n < 8) return 0;
    const avg = mean(steps);
    const x = steps.map(v => v - avg);
    const energy = x.reduce((s, v) => s + v * v, 0);
    if (energy < 1e-6) return 0;
    const maxLag = Math.min(48, Math.floor(n * 0.75));
    let bestLag = 0;
    let bestCorr = 0;
    for (let lag = 3; lag <= maxLag; lag += 1) {
        let sum = 0;
        for (let i = 0; i + lag < n; i += 1) sum += x[i] * x[i + lag];
        const corr = sum / energy;
        if (corr > bestCorr) {
            bestCorr = corr;
            bestLag = lag;
        }
    }
    if (bestCorr < 0.35 || !bestLag) return 0;
    return bestLag * dt;
};

/**
 * Classify the real camera/photo motion inside one shot from per-pair shifts.
 * Left-right oscillation with a slow period = 'float' (gentle sway like floating).
 */
const summarizeMotion = ({ dxs, dys, dss, duration, avgMot, startEdge, endEdge, size }) => {
    const sx = positionStats(dxs);
    const sy = positionStats(dys);
    const runsX = runsOf(dxs);
    const runsY = runsOf(dys);
    const zoomLog = dss.reduce((a, b) => a + b, 0);
    const t = Math.max(0.2, duration);

    if (avgMot < 1.8 && Math.abs(zoomLog) < 0.012) return staticMotion();

    const minAmpX = Math.max(2, size.w * 0.012);
    const minAmpY = Math.max(2, size.h * 0.012);
    const oscX = runsX >= 2 && sx.peak >= minAmpX && sx.path >= Math.abs(sx.net) * 1.7;
    const oscY = runsY >= 2 && sy.peak >= minAmpY && sy.path >= Math.abs(sy.net) * 1.7;

    if (oscX || oscY) {
        const useY = oscY && (!oscX || sy.peak / size.h > (sx.peak / size.w) * 1.3);
        const runs = useY ? runsY : runsX;
        const peak = useY ? sy.peak : sx.peak;
        const dim = useY ? size.h : size.w;
        const steps = useY ? dys : dxs;
        const dt = t / Math.max(1, steps.length);
        const autoPeriod = periodFromAutocorr(steps, dt);
        const period = autoPeriod || (2 * t) / Math.max(1, runs);
        if (period < 0.55) {
            return { motion: 'shake', axis: 'x', swayPeriod: 0, swayAmp: 0 };
        }
        const clamped = Math.max(0.4, Math.min(6, period));
        return {
            motion: 'float',
            axis: useY ? 'y' : 'x',
            swayPeriod: Number(clamped.toFixed(3)),
            swayAmp: Number(Math.min(0.055, Math.max(0.012, peak / dim)).toFixed(4))
        };
    }

    // one-direction pan/tilt (content moves right -> viewport pans left, etc.)
    if (sx.path > 2 && Math.abs(sx.net) >= size.w * 0.018 && Math.abs(sx.net) >= sx.path * 0.5) {
        return { motion: sx.net > 0 ? 'panR' : 'panL', axis: 'x', swayPeriod: 0, swayAmp: 0 };
    }
    if (sy.path > 2 && Math.abs(sy.net) >= size.h * 0.018 && Math.abs(sy.net) >= sy.path * 0.5) {
        return { motion: sy.net > 0 ? 'tiltUp' : 'tiltDown', axis: 'y', swayPeriod: 0, swayAmp: 0 };
    }

    if (zoomLog >= 0.025) return { motion: 'zoomIn', axis: 'x', swayPeriod: 0, swayAmp: 0 };
    if (zoomLog <= -0.025) return { motion: 'zoomOut', axis: 'x', swayPeriod: 0, swayAmp: 0 };

    if (avgMot > 4) {
        if (endEdge > startEdge * 1.3) return { motion: 'zoomIn', axis: 'x', swayPeriod: 0, swayAmp: 0 };
        if (startEdge > endEdge * 1.3) return { motion: 'zoomOut', axis: 'x', swayPeriod: 0, swayAmp: 0 };
        if (zoomLog >= 0.008) return { motion: 'zoomIn', axis: 'x', swayPeriod: 0, swayAmp: 0 };
        if (zoomLog <= -0.008) return { motion: 'zoomOut', axis: 'x', swayPeriod: 0, swayAmp: 0 };
    }
    return staticMotion();
};

const classifySegment = (slice, { isLast, duration, size }) => {
    const br = slice.map(f => f.bright);
    const sat = slice.map(f => f.sat);
    const mot = slice.map(f => f.motAll);
    const edge = slice.map(f => f.edgeDensity);
    const dBright = slice.map(f => f.brightDelta);

    const avgMot = mean(mot);
    const avgSat = mean(sat);
    const maxBright = Math.max(...br, 0);
    const maxDelta = Math.max(...dBright.map(Math.abs), 0);
    const startEdge = mean(edge.slice(0, Math.max(1, Math.floor(edge.length * 0.3))));
    const endEdge = mean(edge.slice(Math.floor(edge.length * 0.7)));
    const startBright = mean(br.slice(0, Math.max(1, Math.floor(br.length * 0.25))));
    const endBright = mean(br.slice(Math.floor(br.length * 0.75)));

    const dxs = [];
    const dys = [];
    const dss = [];
    for (let i = 1; i < slice.length; i += 1) {
        const a = slice[i - 1];
        const b = slice[i];
        // Skip pairs touching a flash/brightness pulse frame.
        if (Math.abs(b.bright - a.bright) > 16) continue;
        const h = alignProfiles(a.col, b.col);
        const v = alignProfiles(a.row, b.row);
        dxs.push(h.shift);
        dys.push(v.shift);
        const logs = [];
        if (h.corr > 0.4) logs.push(Math.log(h.scale));
        if (v.corr > 0.4) logs.push(Math.log(v.scale));
        dss.push(logs.length ? mean(logs) : 0);
    }

    const motion = summarizeMotion({ dxs, dys, dss, duration, avgMot, startEdge, endEdge, size });

    const flash = maxBright > 205 && maxDelta > 35;
    const bw = avgSat < 12;

    let outFx = null;
    const darken = startBright - endBright;
    if (darken > 50 && endBright < 40) outFx = 'tvoff';
    else if (isLast && darken > 40 && endBright < 50) outFx = 'tvoff';

    return {
        ...motion,
        inFx: null,
        outFx,
        flash,
        bw,
        soft: true,
        beat: false
    };
};

const segmentsFromFeats = (feats, cuts, size) => {
    const segments = [];
    for (let i = 0; i < cuts.length - 1; i += 1) {
        const start = cuts[i];
        const end = cuts[i + 1];
        if (end - start < 0.2) continue;
        const slice = feats.filter(f => f.t >= start - 0.001 && f.t < end - 0.001);
        if (!slice.length) continue;
        const cls = classifySegment(slice, {
            isLast: i === cuts.length - 2,
            duration: end - start,
            size
        });
        segments.push({
            start: Number(start.toFixed(3)),
            end: Number(end.toFixed(3)),
            ...cls
        });
    }
    return segments;
};

const assignSlots = segments => {
    const slots = Math.max(1, Math.min(5, segments.length));
    return { slots, segments: segments.map((s, i) => ({ ...s, slot: i % slots })) };
};

const singleSegment = duration => [
    {
        start: 0,
        end: Number(duration.toFixed(3)),
        motion: 'none',
        axis: 'x',
        swayPeriod: 0,
        swayAmp: 0,
        inFx: null,
        outFx: null,
        flash: false,
        bw: false,
        soft: true,
        beat: false
    }
];

const extractAudio = async (videoPath, audioPath) => {
    await run('ffmpeg', [
        '-y',
        '-i',
        videoPath,
        '-vn',
        '-ac',
        '2',
        '-ar',
        '44100',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        audioPath
    ]);
};

export const createTemplateFromVideo = async ({ buffer, name, maxSeconds }) => {
    const limit = Math.min(Number(maxSeconds) || config.jj?.maxSeconds || 30, 45);
    const id = slugify(name);
    const displayName =
        String(name || id)
            .trim()
            .slice(0, 48) || id;

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'levatain-jj-analyze-'));
    const videoPath = path.join(tmp, 'ref.mp4');
    const framesDir = path.join(tmp, 'frames');
    const audioName = `${id}.m4a`;
    const audioDest = path.join(ASSET_DIR, audioName);

    try {
        await fs.writeFile(videoPath, buffer);
        await fs.mkdir(framesDir, { recursive: true });

        let duration = await probeDuration(videoPath);
        if (duration > limit) duration = limit;
        if (duration < 1.5) throw new Error('Video too short (min ~1.5s).');

        await fs.mkdir(ASSET_DIR, { recursive: true });
        await extractAudio(videoPath, audioDest);

        const beat = await detectBeats(audioDest, duration).catch(() => null);
        const grid = normalizeGrid(beat || { period: 0.5, phase: 0 });

        const srcSize = await probeSize(videoPath).catch(() => ({ w: 240, h: 135 }));
        const frameSize =
            srcSize.h > srcSize.w
                ? { w: 180, h: 320 }
                : srcSize.w === srcSize.h
                  ? { w: 240, h: 240 }
                  : { w: 240, h: 135 };

        const hintCuts = await detectScenesFfmpeg(videoPath, duration).catch(() => []);

        let segments = null;
        let method = '';
        let cutCount = 0;

        try {
            const frames = await extractFrames(videoPath, framesDir, duration, frameSize, SAMPLE_FPS);
            if (frames.length >= 2) {
                const feats = await extractFrameFeatures(frames);
                const cuts = detectCuts(feats, duration, hintCuts);
                segments = segmentsFromFeats(feats, cuts, frameSize);
                cutCount = Math.max(0, cuts.length - 2);
                method = `auto (${cuts.length - 1} shots, ${feats.length}f)`;
            }
        } catch (e) {
            method = `analyze skip: ${String(e.message || e).slice(0, 80)}`;
        }

        if (!segments?.length) {
            segments = singleSegment(duration);
            cutCount = 0;
            method = method ? `${method} → single-shot` : 'single-shot';
        }

        const { slots, segments: slotted } = assignSlots(segments);

        const template = await saveTemplate({
            id,
            name: displayName,
            desc: `auto · ${method} · ~${Math.round(60 / grid.period)} BPM`,
            slots,
            audio: audioName,
            duration: Number(duration.toFixed(3)),
            grid,
            segments: slotted
        });

        return {
            template,
            analysis: {
                method,
                bpm: Math.round((60 / grid.period) * 10) / 10,
                period: grid.period,
                phase: grid.phase,
                segments: slotted.length,
                slots,
                duration,
                cuts: cutCount
            }
        };
    } catch (e) {
        await fs.unlink(audioDest).catch(() => {});
        throw e;
    } finally {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
};
