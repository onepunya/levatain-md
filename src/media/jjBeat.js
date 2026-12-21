import { spawn } from 'node:child_process';

const SAMPLE_RATE = 11025;
const HOP = 128;
const DT = HOP / SAMPLE_RATE;
const MIN_BPM = 60;
const MAX_BPM = 200;

const decode = (file, seconds) =>
    new Promise((resolve, reject) => {
        const child = spawn(
            'ffmpeg',
            [
                '-v',
                'error',
                '-t',
                String(seconds),
                '-i',
                file,
                '-ac',
                '1',
                '-ar',
                String(SAMPLE_RATE),
                '-f',
                'f32le',
                '-'
            ],
            { stdio: ['ignore', 'pipe', 'ignore'] }
        );
        const chunks = [];
        child.stdout.on('data', chunk => chunks.push(chunk));
        child.on('error', reject);
        child.on('close', code => {
            if (code !== 0) return reject(new Error('Audio decode failed.'));
            const buffer = Buffer.concat(chunks);
            const usable = buffer.length - (buffer.length % 4);
            resolve(new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + usable)));
        });
    });

const fluxOf = energy => {
    const out = new Float64Array(energy.length);
    for (let f = 3; f < energy.length; f += 1) {
        const prev = (energy[f - 1] + energy[f - 2] + energy[f - 3]) / 3;
        out[f] = Math.min(4, Math.max(0, Math.log(energy[f] + 1e-7) - Math.log(prev + 1e-7)));
    }
    return out;
};

const onsetEnvelope = samples => {
    const frames = Math.floor(samples.length / HOP);
    const alpha = 1 - Math.exp((-2 * Math.PI * 160) / SAMPLE_RATE);
    const full = new Float64Array(frames);
    const low = new Float64Array(frames);
    let y = 0;
    for (let f = 0; f < frames; f += 1) {
        let sumFull = 0;
        let sumLow = 0;
        const base = f * HOP;
        for (let i = 0; i < HOP; i += 1) {
            const x = samples[base + i];
            y += alpha * (x - y);
            sumFull += x * x;
            sumLow += y * y;
        }
        full[f] = sumFull / HOP;
        low[f] = sumLow / HOP;
    }

    const a = fluxOf(full);
    const b = fluxOf(low);
    const raw = new Float64Array(frames);
    const prefix = new Float64Array(frames + 1);
    for (let f = 0; f < frames; f += 1) {
        raw[f] = a[f] * 0.4 + b[f];
        prefix[f + 1] = prefix[f] + raw[f];
    }

    const onset = new Float64Array(frames);
    const half = 21;
    for (let f = 0; f < frames; f += 1) {
        const from = Math.max(0, f - half);
        const to = Math.min(frames, f + half + 1);
        const mean = (prefix[to] - prefix[from]) / (to - from);
        onset[f] = Math.max(0, raw[f] - mean);
    }
    return onset;
};

const tempoCandidate = onset => {
    const minLag = Math.floor(60 / MAX_BPM / DT);
    const maxLag = Math.ceil(60 / MIN_BPM / DT);
    const ac = new Float64Array(maxLag + 2);
    for (let lag = minLag - 1; lag <= maxLag + 1; lag += 1) {
        let sum = 0;
        for (let f = 0; f + lag < onset.length; f += 1) sum += onset[f] * onset[f + lag];
        ac[lag] = sum / Math.max(1, onset.length - lag);
    }

    let best = -1;
    let bestScore = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
        const bpm = 60 / (lag * DT);
        const prior = Math.exp(-0.5 * (Math.log2(bpm / 128) / 0.7) ** 2);
        const score = ac[lag] * prior;
        if (score > bestScore) {
            bestScore = score;
            best = lag;
        }
    }
    if (best < 0) return null;

    const left = ac[best - 1];
    const mid = ac[best];
    const right = ac[best + 1];
    const denom = left - 2 * mid + right;
    const shift = denom < 0 ? (0.5 * (left - right)) / denom : 0;
    return (best + Math.max(-0.5, Math.min(0.5, shift))) * DT;
};

const combSearch = (onset, seconds, periods) => {
    const peak = time => {
        const index = time / DT;
        const f = Math.floor(index);
        return Math.max(onset[f] || 0, onset[f + 1] || 0);
    };

    let best = { score: -1, period: 0, phase: 0 };
    let total = 0;
    let count = 0;
    for (const period of periods) {
        const beats = Math.floor(seconds / period);
        for (let phase = 0; phase < period; phase += DT) {
            let score = 0;
            for (let k = 0; k < beats; k += 1) score += peak(phase + k * period);
            total += score;
            count += 1;
            if (score > best.score) best = { score, period, phase };
        }
    }
    return { ...best, mean: count ? total / count : 0 };
};

export const detectBeats = async (file, seconds, manualBpm) => {
    const samples = await decode(file, seconds);
    const analysed = samples.length / SAMPLE_RATE;
    if (analysed < 2) return null;

    const onset = onsetEnvelope(samples);
    let energy = 0;
    for (const value of onset) energy += value;
    if (energy < 1) return null;

    let periods;
    if (manualBpm) {
        periods = [60 / manualBpm];
    } else {
        const rough = tempoCandidate(onset);
        if (!rough) return null;
        periods = [];
        for (let scale = 0.97; scale <= 1.0301; scale += 0.001) periods.push(rough * scale);
    }

    const found = combSearch(onset, analysed, periods);
    const confidence = found.mean > 0 ? found.score / found.mean : 0;
    if (!manualBpm && confidence < 1.4) return null;
    return { period: found.period, phase: found.phase, bpm: 60 / found.period, confidence };
};

export const normalizeGrid = ({ period, phase }) => {
    let beat = period;
    while (beat > 0.72) beat /= 2;
    while (beat < 0.33) beat *= 2;
    return { period: beat, phase: phase % beat };
};
