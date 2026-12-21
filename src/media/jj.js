import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const ASSET_DIR = fileURLToPath(new URL('../../assets/jj/', import.meta.url));
const OUT_FRAMES = { shrink: 6, tvoff: 6, punch: 5, bars: 6 };

let tail = Promise.resolve();

const enqueue = task => {
    const next = tail.then(task, task);
    tail = next.catch(() => {});
    return next;
};

const run = (command, args) =>
    new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => {
            stdout += chunk;
        });
        child.stderr.on('data', chunk => {
            stderr = (stderr + chunk).slice(-4000);
        });
        child.on('error', reject);
        child.on('close', code => {
            if (code === 0) return resolve(stdout);
            reject(new Error(`${command} exited ${code}: ${stderr.split('\n').slice(-6).join(' ').trim()}`));
        });
    });

const probeDuration = async file => {
    const out = await run('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        file
    ]);
    const value = Number(out.trim());
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid media duration.');
    return value;
};

const zoomExtra = (segment, frames, fps, outLen) => {
    const t = `(on/${fps})`;
    let extra = '';
    if (segment.inFx === 'blurIn') extra += `+0.75*exp(-7*${t})`;
    if (segment.inFx === 'popIn') extra += `+0.45*exp(-12*${t})`;
    if (segment.inFx === 'tiltIn') extra += `+0.32*exp(-8*${t})`;
    if (segment.outFx === 'punch') extra += `+0.55*pow(max(0,(on-${frames - outLen})/${outLen}),2)`;
    return extra;
};

const motionExpr = (segment, frames, fps, beatFrames, offset, extra) => {
    const t = `on/${frames}`;
    const cx = 'iw/2-(iw/zoom/2)';
    const cy = 'ih/2-(ih/zoom/2)';
    // Beat pulse only if the reference itself pulsed on the beat.
    const pulse = coeff => {
        if (!segment.beat) return '';
        const bp = `mod((on+${offset.toFixed(2)})/${beatFrames.toFixed(3)},1)`;
        const amp = segment.soft ? 0.28 : 1;
        return `+${(coeff * amp).toFixed(3)}*exp(-${segment.soft ? 9 : 6}*${bp})`;
    };

    // Gentle left-right (or up-down) floating sway, like the reference.
    if (segment.motion === 'float') {
        const period = Math.max(0.8, Math.min(6, Number(segment.swayPeriod) || 2.4));
        const amp = Math.max(0.008, Math.min(0.06, Number(segment.swayAmp) || 0.03));
        const wave = `sin(2*PI*on/${(fps * period).toFixed(4)})`;
        const z = `1.16${pulse(0.07)}${extra}`;
        if (segment.axis === 'y') {
            return {
                z,
                x: cx,
                y: `max(0,min(ih-ih/zoom,${cy}+${wave}*ih*${amp.toFixed(4)}))`
            };
        }
        return {
            z,
            x: `max(0,min(iw-iw/zoom,${cx}+${wave}*iw*${amp.toFixed(4)}))`,
            y: cy
        };
    }

    if (segment.motion === 'none' || segment.motion === 'static') {
        return { z: `1.02${extra}`, x: cx, y: cy };
    }
    if (segment.motion === 'zoomOut') return { z: `1.16-0.06*${t}${pulse(0.12)}${extra}`, x: cx, y: cy };
    if (segment.motion === 'panL') return { z: `1.16${pulse(0.07)}${extra}`, x: `(iw-iw/zoom)*${t}`, y: cy };
    if (segment.motion === 'panR') return { z: `1.16${pulse(0.07)}${extra}`, x: `(iw-iw/zoom)*(1-${t})`, y: cy };
    if (segment.motion === 'tiltUp') return { z: `1.16${pulse(0.07)}${extra}`, x: cx, y: `(ih-ih/zoom)*(1-${t})` };
    if (segment.motion === 'tiltDown') return { z: `1.16${pulse(0.07)}${extra}`, x: cx, y: `(ih-ih/zoom)*${t}` };
    if (segment.motion === 'tilt') return { z: `1.24+0.06*${t}${pulse(0.07)}${extra}`, x: cx, y: cy };
    if (segment.motion === 'shake') {
        return {
            z: `1.1${pulse(0.06)}${extra}`,
            x: `max(0,min(iw-iw/zoom,${cx}+sin(on*1.6)*iw*0.008))`,
            y: `max(0,min(ih-ih/zoom,${cy}+cos(on*1.3)*ih*0.008))`
        };
    }
    return { z: `1.04+0.06*${t}${pulse(0.12)}${extra}`, x: cx, y: cy };
};

const BAR_SPOTS = [0.55, 0.15, 0.8, 0.35, 0.0, 0.68];

const renderClip = async ({ dir, name, source, segment, frames, videoOffset, beatFrames, offset }) => {
    const { width, height, fps, preset, crf } = config.jj;
    const isVideo = source.type === 'video';
    const outLen = Math.min(frames - 1, OUT_FRAMES[segment.outFx] || 6);
    const startOut = frames - outLen;
    const motion = motionExpr(segment, frames, fps, beatFrames, offset, zoomExtra(segment, frames, fps, outLen));
    const scale = isVideo ? 1.5 : 2;

    const chain = [];
    if (isVideo) chain.push(`fps=${fps}`);
    chain.push(
        `scale=${Math.round(width * scale)}:${Math.round(height * scale)}:force_original_aspect_ratio=increase`,
        `crop=${Math.round(width * scale)}:${Math.round(height * scale)}`,
        `zoompan=z='${motion.z}':x='${motion.x}':y='${motion.y}':d=${isVideo ? 1 : frames}:s=${width}x${height}:fps=${fps}`
    );

    const angles = [];
    if (segment.inFx === 'tiltIn') angles.push('0.14*exp(-6*t)');
    if (segment.motion === 'tilt') angles.push('0.035*sin(2*PI*t/2.2)');
    if (angles.length) chain.push(`rotate=a='${angles.join('+')}':ow=${width}:oh=${height}:c=black`);
    if (segment.inFx === 'blurIn') chain.push(`tmix=frames=5:enable='lt(n,${Math.round(fps * 0.5)})'`);
    if (segment.bw) chain.push('hue=s=0');
    if (segment.flash) chain.push('fade=t=in:st=0:d=0.1:color=white');
    if (segment.outFx === 'bars') {
        BAR_SPOTS.slice(0, outLen).forEach((spot, i) => {
            chain.push(
                `drawbox=x=${Math.round(width * spot)}:y=0:w=${Math.round(width * 0.07)}:h=${height}:color=black:t=fill:enable='gte(n,${startOut + i})'`
            );
        });
    }

    const progress = `max(0,min(1,(n-${startOut})/${Math.max(1, outLen - 1)}))`;
    const needsBackdrop = segment.outFx === 'shrink' || segment.outFx === 'tvoff';
    let graph = `[0:v]${chain.join(',')}[v0];`;
    if (needsBackdrop) {
        const w = segment.outFx === 'shrink' ? `2*round(${width}*(1-0.94*pow(${progress},2))/2)` : String(width);
        const h =
            segment.outFx === 'shrink'
                ? `2*round(${height}*(1-0.94*pow(${progress},2))/2)`
                : `2*round(${height}*(1-0.97*pow(${progress},2))/2)`;
        graph += `[v0]scale=w='${w}':h='${h}':eval=frame[sc];[1:v][sc]overlay=x='(W-w)/2':y='(H-h)/2':shortest=1,format=yuv420p[vo]`;
    } else {
        graph += '[v0]format=yuv420p[vo]';
    }

    const output = path.join(dir, `${name}.mp4`);
    const input = isVideo
        ? [
              '-stream_loop',
              '-1',
              '-ss',
              videoOffset.toFixed(2),
              '-t',
              (frames / fps + 0.3).toFixed(2),
              '-i',
              source.file
          ]
        : ['-loop', '1', '-i', source.file];
    if (needsBackdrop) input.push('-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${fps}`);

    await run('ffmpeg', [
        '-y',
        ...input,
        '-filter_complex',
        graph,
        '-map',
        '[vo]',
        '-frames:v',
        String(frames),
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        String(crf),
        '-r',
        String(fps),
        output
    ]);
    return output;
};

const renderInternal = async ({ template, media }) => {
    const { maxSeconds, fps } = config.jj;
    if (!template || media.length < template.slots) throw new Error('Not enough media for this template.');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'levatain-jj-'));
    try {
        const audioPath = path.join(ASSET_DIR, template.audio);
        const duration = Math.min(template.duration || maxSeconds, await probeDuration(audioPath));
        const grid = template.grid;

        const sources = [];
        for (let i = 0; i < template.slots; i += 1) {
            const item = media[i];
            const file = path.join(dir, `src${i}.${item.ext || (item.type === 'video' ? 'mp4' : 'jpg')}`);
            await fs.writeFile(file, item.buffer);
            const length = item.type === 'video' ? await probeDuration(file).catch(() => 0) : 0;
            sources.push({ file, type: item.type, length });
        }

        const segments = template.timeline(duration, grid);
        const clips = new Map();
        const order = [];
        for (let index = 0; index < segments.length; index += 1) {
            const segment = segments[index];
            const source = sources[segment.slot];
            const variant = source.type === 'video' ? index % 3 : 0;
            const frames = Math.max(2, Math.round(segment.end * fps) - Math.round(segment.start * fps));
            const length = frames / fps;
            const rel = (((segment.start - grid.phase) % grid.period) + grid.period) % grid.period;
            const offset = rel > grid.period - 0.002 ? 0 : rel * fps;
            const key = [
                segment.slot,
                frames,
                segment.motion,
                segment.axis || 'x',
                Math.round((segment.swayPeriod || 0) * 100),
                Math.round((segment.swayAmp || 0) * 1000),
                segment.inFx,
                segment.outFx,
                !!segment.flash,
                !!segment.bw,
                !!segment.soft,
                !!segment.beat,
                Math.round(offset * 2),
                variant
            ].join('|');
            if (!clips.has(key)) {
                const maxOffset = Math.max(0, source.length - length);
                const videoOffset = Math.min((source.length * variant) / 3, maxOffset);
                const file = await renderClip({
                    dir,
                    name: `clip${clips.size}`,
                    source,
                    segment,
                    frames,
                    videoOffset,
                    beatFrames: grid.period * fps,
                    offset
                });
                clips.set(key, file);
            }
            order.push(clips.get(key));
        }

        const listPath = path.join(dir, 'list.txt');
        await fs.writeFile(listPath, order.map(file => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'));

        const output = path.join(dir, 'out.mp4');
        await run('ffmpeg', [
            '-y',
            '-f',
            'concat',
            '-safe',
            '0',
            '-i',
            listPath,
            '-i',
            audioPath,
            '-map',
            '0:v:0',
            '-map',
            '1:a:0',
            '-af',
            `afade=t=out:st=${Math.max(0, duration - 1).toFixed(2)}:d=1`,
            '-t',
            duration.toFixed(2),
            '-c:v',
            'copy',
            '-c:a',
            'aac',
            '-b:a',
            '160k',
            '-movflags',
            '+faststart',
            output
        ]);

        return { buffer: await fs.readFile(output), duration, clips: clips.size };
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
};

export const renderJj = input => enqueue(() => renderInternal(input));
