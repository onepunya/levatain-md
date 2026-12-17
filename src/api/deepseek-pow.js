// Proof-of-work DeepSeek (DeepSeekHashV1), versi JS murni tanpa WASM.
// DeepSeekHashV1 = SHA3-256 dengan ronde pertama Keccak-f dilewati (ronde 1..23).
// Prefix = `${salt}_${expire_at}_`, lalu cari nonce n sehingga hash(prefix + n) == challenge.
// Sudah dicocokkan dengan 2 challenge asli hasil rekaman chat.deepseek.com.

const RCH = [0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000, 0x00000000, 0x80000000];
const RCL = [0x00000001, 0x00008082, 0x0000808a, 0x80008000, 0x0000808b, 0x80000001, 0x80008081, 0x00008009, 0x0000008a, 0x00000088, 0x80008009, 0x8000000a, 0x8000808b, 0x0000008b, 0x00008089, 0x00008003, 0x00008002, 0x00000080, 0x0000800a, 0x8000000a, 0x80008081, 0x00008080, 0x80000001, 0x80008008];
const R = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]];
const ROT = new Array(25);
const PI = new Array(25);
for (let x = 0; x < 5; x++) {
    for (let y = 0; y < 5; y++) {
        ROT[x + 5 * y] = R[x][y];
        PI[x + 5 * y] = y + 5 * ((2 * x + 3 * y) % 5);
    }
}

const H = new Uint32Array(25);
const L = new Uint32Array(25);
const BH = new Uint32Array(25);
const BL = new Uint32Array(25);
const CH = new Uint32Array(5);
const CL = new Uint32Array(5);
const BLOCK = Buffer.alloc(136);

function permute(from, to) {
    for (let r = from; r < to; r++) {
        for (let x = 0; x < 5; x++) {
            CH[x] = H[x] ^ H[x + 5] ^ H[x + 10] ^ H[x + 15] ^ H[x + 20];
            CL[x] = L[x] ^ L[x + 5] ^ L[x + 10] ^ L[x + 15] ^ L[x + 20];
        }
        for (let x = 0; x < 5; x++) {
            const a = (x + 4) % 5;
            const b = (x + 1) % 5;
            const dh = CH[a] ^ ((CH[b] << 1) | (CL[b] >>> 31));
            const dl = CL[a] ^ ((CL[b] << 1) | (CH[b] >>> 31));
            for (let y = 0; y < 25; y += 5) { H[x + y] ^= dh; L[x + y] ^= dl; }
        }
        for (let i = 0; i < 25; i++) {
            const n = ROT[i];
            const h = H[i];
            const l = L[i];
            let nh;
            let nl;
            if (n === 0) { nh = h; nl = l; }
            else if (n < 32) { nh = (h << n) | (l >>> (32 - n)); nl = (l << n) | (h >>> (32 - n)); }
            else if (n === 32) { nh = l; nl = h; }
            else { const m = n - 32; nh = (l << m) | (h >>> (32 - m)); nl = (h << m) | (l >>> (32 - m)); }
            BH[PI[i]] = nh >>> 0;
            BL[PI[i]] = nl >>> 0;
        }
        for (let y = 0; y < 25; y += 5) {
            for (let x = 0; x < 5; x++) {
                const i = y + x;
                const j = y + ((x + 1) % 5);
                const k = y + ((x + 2) % 5);
                H[i] = BH[i] ^ (~BH[j] & BH[k]);
                L[i] = BL[i] ^ (~BL[j] & BL[k]);
            }
        }
        H[0] ^= RCH[r];
        L[0] ^= RCL[r];
    }
}

// Hash satu blok (pesan < 136 byte). skipFirstRound=true -> DeepSeekHashV1.
export function keccakHex(buf, skipFirstRound = true) {
    if (buf.length >= 136) throw new Error('pesan terlalu panjang untuk PoW');
    H.fill(0);
    L.fill(0);
    BLOCK.fill(0);
    buf.copy(BLOCK);
    BLOCK[buf.length] ^= 0x06;
    BLOCK[135] ^= 0x80;
    for (let i = 0; i < 17; i++) {
        L[i] ^= BLOCK.readUInt32LE(i * 8);
        H[i] ^= BLOCK.readUInt32LE(i * 8 + 4);
    }
    permute(skipFirstRound ? 1 : 0, 24);
    const out = Buffer.alloc(32);
    for (let i = 0; i < 4; i++) {
        out.writeUInt32LE(L[i], i * 8);
        out.writeUInt32LE(H[i], i * 8 + 4);
    }
    return out.toString('hex');
}

export async function solvePow({ challenge, salt, expire_at: expireAt, difficulty }) {
    const prefix = `${salt}_${expireAt}_`;
    const max = Math.max(1, Number(difficulty) || 144000);
    for (let n = 0; n < max; n++) {
        if (keccakHex(Buffer.from(prefix + n)) === challenge) return n;
        if (n % 8192 === 8191) await new Promise((r) => setImmediate(r));
    }
    return null;
}

export const buildPowHeader = (ch, answer) => Buffer.from(JSON.stringify({
    algorithm: ch.algorithm || 'DeepSeekHashV1',
    challenge: ch.challenge,
    salt: ch.salt,
    answer,
    signature: ch.signature,
    target_path: ch.target_path,
})).toString('base64');
