// Tes offline untuk jalur DeepSeek (tanpa jaringan): PoW, parser SSE, dan rantai fallback ke Gemini.
import assert from 'node:assert/strict';

process.env.OWNER_NUMBER ||= '6280000000000';
process.env.PAIRING_NUMBER ||= '6280000000000';
process.env.DEEPSEEK_TOKEN_1 = 'tok-1';
process.env.DEEPSEEK_TOKEN_2 = 'tok-2';
process.env.DEEPSEEK_HIF_DLIQ_1 = 'dliq-1';
process.env.DEEPSEEK_HIF_LEIM_1 = 'leim-1';
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.GEMINI_COOKIE = '';
process.env.DEEPSEEK_DELETE_SESSION = 'false';

const { solvePow, keccakHex, buildPowHeader } = await import('../src/api/deepseek-pow.js');
const { createStreamParser } = await import('../src/api/deepseek-web.js');

let passed = 0;
const ok = (name) => { passed++; console.log(`  ok  ${name}`); };

// 1) PoW: dua challenge asli hasil rekaman chat.deepseek.com
const vectors = [
    { challenge: '252e9e3a886bb6663e9bd1512754d22cbbf83a8a16a04785c3f37728a3912cde', salt: '596b1f18088f9efdfcef', expire_at: 1797344012775, answer: 71585 },
    { challenge: '54bc9086757fffcc63cb06d1aee594ff54346744ea8d58de4fac54eab04ae662', salt: '59ba9015a79f0e846a49', expire_at: 1797344105703, answer: 60645 },
];
for (const v of vectors) {
    if (!v.expire_at) continue;
    assert.equal(keccakHex(Buffer.from(`${v.salt}_${v.expire_at}_${v.answer}`)), v.challenge);
    assert.equal(await solvePow({ ...v, difficulty: 144000 }), v.answer);
    ok(`PoW cocok dengan challenge asli (answer ${v.answer})`);
}
const hdr = JSON.parse(Buffer.from(buildPowHeader({ challenge: 'c', salt: 's', signature: 'g', target_path: '/x' }, 7), 'base64').toString());
assert.deepEqual(hdr, { algorithm: 'DeepSeekHashV1', challenge: 'c', salt: 's', answer: 7, signature: 'g', target_path: '/x' });
ok('format header x-ds-pow-response');

// 2) Parser SSE: format JSON-patch
const patch = [
    'event: ready', 'data: {"request_message_id":1,"response_message_id":2}', '',
    'event: update_session', 'data: {"updated_at":1}', '',
    'data: {"v":{"response":{"message_id":2,"fragments":[{"id":2,"type":"RESPONSE","content":"Hal"}]}}}', '',
    'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"o, "}', '',
    'data: {"v":"dunia"}', '',
    'data: {"p":"response","o":"BATCH","v":[{"p":"quasi_status","v":"FINISHED"}]}', '',
    'event: title', 'data: {"content":"Sapaan"}', '',
    'event: close', 'data: {"click_behavior":"none"}', '',
].join('\n');
let p = createStreamParser();
for (let i = 0; i < patch.length; i += 7) p.push(patch.slice(i, i + 7)); // potong di sembarang tempat
p.end();
assert.equal(p.result().text, 'Halo, dunia');
ok('parser SSE format JSON-patch (chunk terpotong)');

// 2b) Parser: balasan asli dari chat.deepseek.com (fixture), dipotong per 13 karakter
{
    const { readFileSync } = await import('node:fs');
    const real = readFileSync(new URL('../test/fixtures/deepseek-sse-real.txt', import.meta.url), 'utf8');
    const rp = createStreamParser();
    for (let i = 0; i < real.length; i += 13) rp.push(real.slice(i, i + 13));
    rp.end();
    const r = rp.result();
    assert.equal(r.text, 'Saya baik-baik saja, terima kasih! 😊\n\nKamu lagi ngapain? Ada yang bisa saya bantu?');
    assert.equal(r.error, null);
    ok('parser membaca balasan SSE asli DeepSeek');
}

// 3) Parser: patch dengan fragmen THINK + RESPONSE baru lewat APPEND
p = createStreamParser();
p.push([
    'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"mikir"}]}}}',
    'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"Jawab"}]}',
    'data: {"p":"response/fragments/-1/content","o":"APPEND","v":" akhir [citation:1]"}', '',
].join('\n'));
p.end();
assert.equal(p.result().text, 'Jawab akhir');
ok('parser mengabaikan THINK dan membuang [citation:n]');

// 4) Parser: format lama ala OpenAI
p = createStreamParser();
p.push('data: {"choices":[{"index":0,"delta":{"type":"thinking","content":"x"}}]}\ndata: {"choices":[{"index":0,"delta":{"type":"text","content":"Hai"}}]}\ndata: [DONE]\n');
p.end();
assert.equal(p.result().text, 'Hai');
ok('parser format lama (choices/delta)');

// 5) Rantai provider dengan fetch palsu
const { llmApi } = await import('../src/api/llm.js');
const realFetch = globalThis.fetch;
const calls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sse = (text) => new Response(`event: ready\ndata: {}\n\ndata: {"v":{"response":{"fragments":[{"type":"RESPONSE","content":${JSON.stringify(text)}}]}}}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
const POW_ANSWER = 321;
const salt = 'abcd1234abcd1234abcd';
const expire = 1900000000000;
const challenge = keccakHex(Buffer.from(`${salt}_${expire}_${POW_ANSWER}`));

let mode = 'ok';
globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push(u.replace(/^https?:\/\/[^/]+/, '').split('?')[0] + (u.includes('google') ? '@gemini' : ''));
    if (u.includes('generativelanguage')) return json({ candidates: [{ content: { parts: [{ text: 'dari gemini' }] } }] });
    if (mode === 'auth1' && init.headers?.authorization === 'Bearer tok-1') return json({ code: 40003, msg: 'Authorization Failed (invalid token)', data: null });
    if (mode === 'auth') return json({ code: 40003, msg: 'Authorization Failed (invalid token)', data: null });
    if (u.endsWith('/chat_session/create')) return json({ code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: { id: 'sess-1' } } });
    if (u.endsWith('/create_pow_challenge')) return json({ code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: { challenge: { algorithm: 'DeepSeekHashV1', challenge, salt, signature: 'sig', difficulty: 1000, expire_at: expire, expire_after: 300000, target_path: '/api/v0/chat/completion' } } } });
    if (u.endsWith('/chat/completion')) {
        const pow = JSON.parse(Buffer.from(init.headers['x-ds-pow-response'], 'base64').toString());
        assert.equal(pow.answer, POW_ANSWER);
        assert.equal(JSON.parse(init.body).chat_session_id, 'sess-1');
        const first = init.headers.authorization === 'Bearer tok-1';
        assert.equal(init.headers['x-hif-dliq'], first ? 'dliq-1' : undefined);
        assert.equal(init.headers['x-hif-leim'], first ? 'leim-1' : undefined);
        return sse('dari deepseek');
    }
    throw new Error(`url tak terduga: ${u}`);
};

const msg = [{ role: 'user', content: 'halo' }];
assert.equal(await llmApi.chatAI(msg, 'sys'), 'dari deepseek');
assert.ok(!calls.some((c) => c.includes('@gemini')));
ok('DeepSeek jadi provider utama (Gemini tidak dipanggil)');

calls.length = 0; mode = 'auth1';
for (let i = 0; i < 2; i++) assert.equal(await llmApi.chatAI(msg, 'sys'), 'dari deepseek');
assert.ok(!calls.some((c) => c.includes('@gemini')));
ok('akun DeepSeek 1 ditolak -> akun 2 dipakai (Gemini tidak dipanggil)');

calls.length = 0; mode = 'auth';
assert.equal(await llmApi.chatAI(msg, 'sys'), 'dari gemini');
assert.ok(calls.some((c) => c.includes('@gemini')));
ok('token DeepSeek ditolak -> fallback ke Gemini');

calls.length = 0; mode = 'ok';
assert.equal(await llmApi.chatAI(msg, 'sys'), 'dari gemini');
assert.ok(!calls.some((c) => c.includes('chat_session')));
ok('circuit breaker: DeepSeek dilewati sementara setelah gagal');

calls.length = 0;
const img = [{ buffer: Buffer.from('x'), mimetype: 'image/png', filename: 'a.png' }];
assert.equal(await llmApi.chatAI(msg, 'sys', img), 'dari gemini');
assert.ok(!calls.some((c) => c.includes('chat_session')));
ok('permintaan bergambar langsung ke Gemini');

globalThis.fetch = realFetch;
console.log(`\n${passed} tes lolos`);
process.exit(0);
