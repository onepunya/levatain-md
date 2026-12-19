import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectBeats, normalizeGrid } from './jjBeat.js';
import { saveTemplate } from './jjTemplates.js';
import { config } from '../config.js';

const ASSET_DIR = fileURLToPath(new URL('../../assets/jj/', import.meta.url));
const MOTIONS = ['zoomIn', 'zoomOut', 'panL', 'panR', 'tilt', 'shake'];
const SAMPLE_FPS = 8;
const FRAME_W = 240;
const FRAME_H = 135;

const run = (command, args, opts = {}) => new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-10000); });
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

const probeDuration = async (file) => {
    const { stdout } = await run('ffprobe', [
        '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', file
    ]);
    const value = Number(stdout.trim());
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid media duration.');
    return value;
};

const slugify = (name) => String(name || 'jj')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || `jj-${Date.now()}`;

const median = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

let cvPromise = null;

const loadOpenCv = async () => {
    if (cvPromise) return cvPromise;
    cvPromise = (async () => {
        const mod = await import('@techstark/opencv-js');
        const cvModule = mod.default || mod;
        let cv;
        if (cvModule instanceof Promise) {
            cv = await cvModule;
        } else if (cvModule.Mat) {
            cv = cvModule;
        } else {
            await new Promise((resolve) => {
                cvModule.onRuntimeInitialized = () => resolve();
            });
            cv = cvModule;
        }
        return cv;
    })().catch((e) => {
        cvPromise = null;
        throw e;
    });
    return cvPromise;
};

const extractFrames = async (videoPath, dir, duration, fps = SAMPLE_FPS) => {
    const pattern = path.join(dir, 'f_%04d.png');
    await run('ffmpeg', [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-t', String(duration),
        '-i', videoPath,
        '-vf', `fps=${fps},scale=${FRAME_W}:${FRAME_H}:force_original_aspect_ratio=decrease,pad=${FRAME_W}:${FRAME_H}:(ow-iw)/2:(oh-ih)/2`,
        '-q:v', '3',
        pattern
    ]);
    const files = (await fs.readdir(dir))
        .filter(n => /^f_\d+\.png$/.test(n))
        .sort();
    return files.map((n, i) => ({ file: path.join(dir, n), t: i / fps }));
};

/** Multi-threshold ffmpeg scene + blackframe hints. */
const detectScenesFfmpeg = async (videoPath, duration) => {
    const collect = async (expr) => {
        const args = [
            '-hide_banner', '-nostats',
            '-t', String(duration),
            '-i', videoPath,
            '-vf', `select='${expr}',showinfo`,
            '-an', '-f', 'null', '-'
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
            if (Number.isFinite(t) && t > 0.15 && t < duration - 0.1) times.push(Number(t.toFixed(3)));
        }
        return times;
    };

    const hard = await collect('gt(scene\\,0.30)');
    const soft = await collect('gt(scene\\,0.18)');
    const times = new Set([0, ...hard, ...soft]);
    times.add(Number(duration.toFixed(3)));
    const cuts = [...times].sort((a, b) => a - b);
    const merged = [cuts[0]];
    for (let i = 1; i < cuts.length; i += 1) {
        if (cuts[i] - merged[merged.length - 1] < 0.32) {
            if (i === cuts.length - 1) merged[merged.length - 1] = cuts[i];
            continue;
        }
        merged.push(cuts[i]);
    }
    return merged;
};

/**
 * Rich per-frame features via OpenCV.js — free, local, no API.
 */
const extractFrameFeatures = async (frames) => {
    const cv = await loadOpenCv();
    const sharp = (await import('sharp')).default;

    const feats = [];
    let prevGray = null;
    let prevHist = null;
    let prevMean = null;

    for (const frame of frames) {
        const { data, info } = await sharp(frame.file)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });

        const imgData = {
            data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
            width: info.width,
            height: info.height
        };
        const src = cv.matFromImageData(imgData);
        const gray = new cv.Mat();
        const hsv = new cv.Mat();
        cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
        cv.cvtColor(src, hsv, cv.COLOR_RGBA2RGB);
        cv.cvtColor(hsv, hsv, cv.COLOR_RGB2HSV);

        const w = gray.cols;
        const h = gray.rows;
        const bright = cv.mean(gray)[0];

        const ch = new cv.MatVector();
        cv.split(hsv, ch);
        const sat = cv.mean(ch.get(1))[0];
        ch.delete();

        // histogram for scene change
        const hist = new cv.Mat();
        const gvec = new cv.MatVector();
        gvec.push_back(gray);
        cv.calcHist(gvec, [0], new cv.Mat(), hist, [48], [0, 256], false);
        cv.normalize(hist, hist, 0, 1, cv.NORM_MINMAX);
        let histDiff = 0;
        if (prevHist) histDiff = cv.compareHist(prevHist, hist, cv.HISTCMP_BHATTACHARYYA);
        gvec.delete();

        // region motion (L/C/R + border vs center) for pan/zoom/shake
        let motL = 0;
        let motC = 0;
        let motR = 0;
        let motBorder = 0;
        let motCenter = 0;
        let motAll = 0;
        let brightDelta = 0;

        if (prevGray) {
            const delta = new cv.Mat();
            cv.absdiff(prevGray, gray, delta);
            motAll = cv.mean(delta)[0];

            const third = Math.floor(w / 3);
            const left = delta.roi(new cv.Rect(0, 0, third, h));
            const mid = delta.roi(new cv.Rect(third, 0, third, h));
            const right = delta.roi(new cv.Rect(third * 2, 0, w - third * 2, h));
            motL = cv.mean(left)[0];
            motC = cv.mean(mid)[0];
            motR = cv.mean(right)[0];
            left.delete();
            mid.delete();
            right.delete();

            const m = 8;
            const borderMask = new cv.Mat.zeros(h, w, cv.CV_8UC1);
            // approximate border band energy vs center
            const top = delta.roi(new cv.Rect(0, 0, w, m));
            const bot = delta.roi(new cv.Rect(0, h - m, w, m));
            const cen = delta.roi(new cv.Rect(m, m, Math.max(1, w - 2 * m), Math.max(1, h - 2 * m)));
            motBorder = (cv.mean(top)[0] + cv.mean(bot)[0]) / 2;
            motCenter = cv.mean(cen)[0];
            top.delete();
            bot.delete();
            cen.delete();
            borderMask.delete();
            delta.delete();
            prevGray.delete();
        }
        if (prevMean != null) brightDelta = bright - prevMean;

        // dark vertical bars: column means
        let barScore = 0;
        {
            const colMeans = [];
            const step = Math.max(1, Math.floor(w / 24));
            for (let x = 0; x < w; x += step) {
                const col = gray.roi(new cv.Rect(x, 0, Math.min(step, w - x), h));
                colMeans.push(cv.mean(col)[0]);
                col.delete();
            }
            const cMed = median(colMeans);
            const darkCols = colMeans.filter(v => v < cMed * 0.45 && v < 50).length;
            barScore = darkCols / Math.max(1, colMeans.length);
        }

        // edge density (rough zoom / detail)
        const edges = new cv.Mat();
        cv.Canny(gray, edges, 60, 150);
        const edgeDensity = cv.mean(edges)[0] / 255;
        edges.delete();

        feats.push({
            t: frame.t,
            bright,
            sat,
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

        prevGray = gray.clone();
        if (prevHist) prevHist.delete();
        prevHist = hist;
        prevMean = bright;

        src.delete();
        gray.delete();
        hsv.delete();
    }

    if (prevGray) prevGray.delete();
    if (prevHist) prevHist.delete();
    return feats;
};

const buildCutsFromFeats = (feats, duration, ffmpegCuts) => {
    const diffs = feats.map(f => f.histDiff);
    const med = median(diffs);
    const thresh = Math.max(0.18, med * 2.0);

    const cuts = new Set([0]);
    for (const f of feats) {
        if (f.histDiff >= thresh && f.t > 0.25) cuts.add(Number(f.t.toFixed(3)));
        // flash spike often marks a cut/effect boundary
        if (f.brightDelta > 35 && f.t > 0.25) cuts.add(Number(f.t.toFixed(3)));
    }
    for (const c of ffmpegCuts || []) cuts.add(c);
    cuts.add(Number(duration.toFixed(3)));

    const sorted = [...cuts].sort((a, b) => a - b);
    const merged = [sorted[0]];
    for (let i = 1; i < sorted.length; i += 1) {
        if (sorted[i] - merged[merged.length - 1] < 0.30) {
            if (i === sorted.length - 1) merged[merged.length - 1] = sorted[i];
            continue;
        }
        merged.push(sorted[i]);
    }
    return merged;
};

const classifySegment = (slice, index, isLast) => {
    const br = slice.map(f => f.bright);
    const sat = slice.map(f => f.sat);
    const mot = slice.map(f => f.motAll);
    const motL = slice.map(f => f.motL);
    const motR = slice.map(f => f.motR);
    const motC = slice.map(f => f.motC);
    const bar = slice.map(f => f.barScore);
    const edge = slice.map(f => f.edgeDensity);
    const dBright = slice.map(f => f.brightDelta);

    const avgMot = mean(mot);
    const avgL = mean(motL);
    const avgR = mean(motR);
    const avgC = mean(motC);
    const avgBar = mean(bar);
    const avgSat = mean(sat);
    const maxBright = Math.max(...br, 0);
    const medBright = median(br);
    const maxDelta = Math.max(...dBright.map(Math.abs), 0);
    const startEdge = mean(edge.slice(0, Math.max(1, Math.floor(edge.length * 0.3))));
    const endEdge = mean(edge.slice(Math.floor(edge.length * 0.7)));
    const endBright = mean(br.slice(Math.floor(br.length * 0.75)));
    const startBright = mean(br.slice(0, Math.max(1, Math.floor(br.length * 0.25))));
    const len = slice[slice.length - 1].t - slice[0].t;

    // --- flash ---
    const flash = maxBright > 200 && maxDelta > 40;

    // --- bw ---
    const bw = avgSat < 38;

    // --- motion ---
    // Prefer zoom/pan/tilt. Almost never use shake (camera jitter looks bad vs most JJ refs).
    let motion = 'zoomIn';
    const lrBias = avgL - avgR;
    if (avgL > avgR * 1.35 && avgL > 12) {
        motion = 'panL';
    } else if (avgR > avgL * 1.35 && avgR > 12) {
        motion = 'panR';
    } else if (endEdge > startEdge * 1.25 && avgMot > 8) {
        motion = 'zoomIn';
    } else if (startEdge > endEdge * 1.25 && avgMot > 8) {
        motion = 'zoomOut';
    } else if (avgMot > 12 && avgMot <= 40) {
        motion = 'tilt';
    } else if (avgMot > 6) {
        motion = index % 2 === 0 ? 'zoomIn' : 'zoomOut';
    }
    // shake only if extreme chaotic motion with no directional bias
    if (avgMot > 48 && Math.abs(lrBias) < 4 && avgC > 30) {
        motion = 'shake';
    }

    // --- inFx ---
    let inFx = 'blurIn';
    if (flash) inFx = 'popIn';
    else if (motion === 'tilt') inFx = 'tiltIn';
    else if (slice[0]?.brightDelta > 25) inFx = 'popIn';
    else if (index % 4 === 2) inFx = 'popIn';

    // --- outFx ---
    let outFx = null;
    const tail = slice.slice(Math.floor(slice.length * 0.7));
    const tailBar = mean(tail.map(f => f.barScore));
    const tailMot = mean(tail.map(f => f.motAll));
    const darken = startBright - endBright;

    if (tailBar > 0.18 || avgBar > 0.22) {
        outFx = 'bars';
    } else if (darken > 40 && endBright < 55) {
        outFx = 'tvoff';
    } else if (darken > 25 && endEdge < startEdge * 0.7) {
        outFx = 'shrink';
    } else if (len < 0.9 || (tailMot > 28 && len < 1.4)) {
        outFx = 'punch';
    } else if (isLast) {
        outFx = darken > 15 ? 'tvoff' : 'shrink';
    } else if (index % 5 === 3) {
        outFx = 'bars';
    } else if (index % 4 === 1 && len < 1.6) {
        outFx = 'punch';
    }

    return {
        motion,
        inFx,
        outFx,
        flash,
        bw,
        soft: true
    };
};

const analyzeFramesOpenCv = async (frames, duration, ffmpegCuts) => {
    const feats = await extractFrameFeatures(frames);
    if (feats.length < 3) return null;

    const cuts = buildCutsFromFeats(feats, duration, ffmpegCuts);
    const segments = [];

    for (let i = 0; i < cuts.length - 1; i += 1) {
        const start = cuts[i];
        const end = cuts[i + 1];
        if (end - start < 0.22) continue;

        const slice = feats.filter(f => f.t >= start - 0.01 && f.t < end + 0.01);
        if (slice.length < 1) continue;

        const cls = classifySegment(slice, i, i === cuts.length - 2);
        segments.push({
            start: Number(start.toFixed(3)),
            end: Number(end.toFixed(3)),
            ...cls
        });
    }

    return { segments, cuts: Math.max(0, cuts.length - 1), feats: feats.length };
};

const segmentsFromCuts = (cuts, duration) => {
    const segments = [];
    for (let i = 0; i < cuts.length - 1; i += 1) {
        const start = cuts[i];
        const end = Math.min(duration, cuts[i + 1]);
        if (end - start < 0.25) continue;
        const motion = MOTIONS[i % MOTIONS.length];
        const len = end - start;
        segments.push({
            start: Number(start.toFixed(3)),
            end: Number(end.toFixed(3)),
            motion,
            inFx: motion === 'tilt' ? 'tiltIn' : (i % 3 === 1 ? 'popIn' : 'blurIn'),
            outFx: len < 1 ? 'punch' : (i === cuts.length - 2 ? 'tvoff' : (i % 4 === 2 ? 'shrink' : (i % 5 === 3 ? 'bars' : null))),
            flash: false,
            bw: false,
            soft: true
        });
    }
    return segments;
};

const beatGridSegments = (duration, period, phase = 0) => {
    const segments = [];
    let t = Math.max(0, phase % period);
    if (t > period * 0.5) t = 0;
    let i = 0;
    while (t < duration - 0.2) {
        const beats = 2 + (i % 3);
        let end = Math.min(duration, phase + Math.round((t + beats * period - phase) / period) * period);
        if (end <= t + 0.35) end = Math.min(duration, t + period * 2);
        const motion = MOTIONS[i % MOTIONS.length];
        segments.push({
            start: Number(t.toFixed(3)),
            end: Number(end.toFixed(3)),
            motion,
            inFx: motion === 'tilt' ? 'tiltIn' : (i % 3 === 0 ? 'blurIn' : 'popIn'),
            outFx: end - t < 1.1 ? 'punch' : (i % 4 === 2 ? 'shrink' : (i % 5 === 3 ? 'bars' : null)),
            flash: i % 8 === 4,
            bw: false,
            soft: true
        });
        t = end;
        i += 1;
        if (i > 28) break;
    }
    if (!segments.length) {
        segments.push({
            start: 0, end: Number(duration.toFixed(3)),
            motion: 'zoomIn', inFx: 'blurIn', outFx: 'tvoff',
            flash: false, bw: false, soft: true
        });
    }
    return segments;
};

const assignSlots = (segments) => {
    const ideal = segments.length <= 4 ? Math.min(3, segments.length)
        : segments.length <= 9 ? 4 : 5;
    const slots = Math.max(1, ideal);
    return { slots, segments: segments.map((s, i) => ({ ...s, slot: i % slots })) };
};

const extractAudio = async (videoPath, audioPath) => {
    await run('ffmpeg', [
        '-y', '-i', videoPath,
        '-vn', '-ac', '2', '-ar', '44100',
        '-c:a', 'aac', '-b:a', '160k',
        audioPath
    ]);
};

export const createTemplateFromVideo = async ({ buffer, name, maxSeconds }) => {
    const limit = Math.min(Number(maxSeconds) || config.jj?.maxSeconds || 30, 45);
    const id = slugify(name);
    const displayName = String(name || id).trim().slice(0, 48) || id;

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

        // FFmpeg cuts always (cheap, merges with OpenCV)
        const ffmpegCuts = await detectScenesFfmpeg(videoPath, duration).catch(() => [0, duration]);

        let segments = null;
        let method = '';
        let cutCount = 0;

        try {
            const frames = await extractFrames(videoPath, framesDir, duration, SAMPLE_FPS);
            if (frames.length >= 3) {
                const result = await analyzeFramesOpenCv(frames, duration, ffmpegCuts);
                if (result?.segments?.length) {
                    segments = result.segments;
                    cutCount = result.cuts;
                    method = `opencv-js+ffmpeg (${cutCount} cuts, ${result.feats}f)`;
                }
            }
        } catch (e) {
            method = `opencv-js skip: ${String(e.message || e).slice(0, 80)}`;
        }

        if (!segments?.length) {
            cutCount = Math.max(0, ffmpegCuts.length - 1);
            if (cutCount >= 2) {
                segments = segmentsFromCuts(ffmpegCuts, duration);
                method = `ffmpeg scene (${cutCount} cuts)`;
            }
        }

        if (!segments?.length) {
            segments = beatGridSegments(duration, grid.period, grid.phase);
            method = method ? `${method} → beat-grid` : 'beat-grid';
        }

        // light beat snap
        const { period, phase } = grid;
        segments = segments.map(s => {
            const snap = (t) => {
                const n = Math.round((t - phase) / period);
                return Math.max(0, Math.min(duration, phase + n * period));
            };
            let start = s.start;
            let end = s.end;
            if (Math.abs(snap(start) - start) < 0.09) start = snap(start);
            if (Math.abs(snap(end) - end) < 0.09) end = snap(end);
            if (end <= start + 0.2) end = Math.min(duration, start + period * 2);
            return { ...s, start: Number(start.toFixed(3)), end: Number(end.toFixed(3)) };
        }).filter(s => s.end > s.start + 0.18);

        if (!segments.length) {
            segments = beatGridSegments(duration, period, phase);
            method = 'beat-grid (empty after filter)';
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
