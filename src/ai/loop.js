import { getAgentTool, runAgentTool, redactSecrets, getToolFlags } from './tools.js';

const DEFAULTS = {
    maxSteps: 8,
    maxStepsUser: 4,
    maxChars: 4_000,
    timeoutMs: 120_000,
    timeoutMsUser: 60_000,
    maxRepeat: 2,
    maxParallel: 4
};

const clip = (text, max) => {
    const s = String(text ?? '');
    return s.length > max ? `${s.slice(0, max)}…` : s;
};

const CONTINUE_NOTE =
    'Next: call ONE more tool if you still need info (or batch several independent read-only tools with "tools":[{"command":"","args":""},...] in a single response), or give the final answer with command="chat" and the full answer in "message" (the user cannot see raw tool output, so include what matters).';
const LIMIT_NOTE =
    'TOOL LIMIT REACHED. Do not call any more tools. Give the final answer now with command="chat": say what was done, what was found, and what is still unfinished.';
const TAINT_NOTE =
    'Blocked: untrusted web content was already read in this run, so tools that change files, run code, post data or schedule tasks are disabled until the owner sends a new message. Finish with what you have, or tell the owner what you would do next.';
const REFUSAL_RE =
    /tidak diprogram|hanya menghasilkan teks|tidak (bisa|dapat) (mengirim|membuat|mengakses) (file|berkas)|not programmed|only generate text|only (a )?text|can'?t (send|create) files?/i;
const REFUSAL_NOTE =
    'Your last reply was a refusal, but you DO have tools. Work inside the sandbox: use listdir / search_in_files / readfile (read-only) to look at project code, write results with sandbox_write <name>, and deliver a file with send_file .sandbox/<name> (line 2 = caption). Do not modify the real project files unless the owner explicitly asked. Never say you cannot send files or only generate text. Finish the user request now, or give a normal final answer that says what was done and what is missing.';
const SKIP_NOTE = 'Skipped because an earlier call in the same batch failed or was blocked.';

const emptyFallback = lastOutput => (lastOutput ? `Done. Last tool output:\n${clip(lastOutput, 1500)}` : 'Done.');

const isRefusal = result => {
    if (!result || result.command !== 'chat') return false;
    const text = [result.message, ...(Array.isArray(result.messages) ? result.messages : [])]
        .map(x => String(x || ''))
        .join('\n');
    return REFUSAL_RE.test(text);
};

const describeToolStep = (command, args, output, ok) => {
    const name = String(command || '').toLowerCase();
    const raw = String(args || '').trim();
    const firstLine = raw.split(/\r?\n/, 1)[0].trim();
    const firstArg = firstLine.split(/\s+/, 1)[0];

    if (name === 'readfile') return firstArg ? `File dibaca: ${firstArg}` : 'Membaca file';
    if (name === 'edit_file' || name === 'editfile' || name === 'patch_file')
        return firstArg ? `File diedit: ${firstArg}` : 'Mengedit file';
    if (name === 'writefile' || name === 'write_file')
        return firstArg ? `File dibuat/ditulis: ${firstArg}` : 'Menulis file';
    if (name === 'deletefile' || name === 'delete_file' || name === 'rmfile')
        return firstArg ? `Target dihapus: ${firstArg}` : 'Menghapus file';
    if (name === 'listdir' || name === 'lsdir' || name === 'list_dir') return `Folder: ${firstArg || '.'}`;
    if (name === 'exec' || name === 'sh' || name === 'term' || name === 'sandbox_exec') {
        const install = /\b(npm\s+(?:i|install)|pnpm\s+add|yarn\s+add|bun\s+add)\b\s*([^;&|]*)/i.exec(raw);
        if (install) {
            const packages = install[2]
                .trim()
                .split(/\s+/)
                .filter(x => x && !x.startsWith('-'));
            const packageText = packages.length ? packages.join(', ') : 'dependensi dari package.json';
            return `${ok ? 'Berhasil dipasang' : 'Instalasi gagal'}: ${packageText}`;
        }
        return `Perintah: ${clip(raw, 110)}`;
    }
    return '';
};

const usableTool = (name, isOwner) => {
    const tool = getAgentTool(name);
    return !!tool && (!tool.ownerOnly || isOwner);
};

export function extractCalls(result, isOwner, limit = DEFAULTS.maxParallel) {
    if (!result) return [];
    if (Array.isArray(result.tools) && result.tools.length) {
        const calls = result.tools
            .filter(c => c && typeof c === 'object' && usableTool(c.command, isOwner))
            .slice(0, Math.max(1, limit))
            .map(c => ({ command: String(c.command), args: String(c.args ?? '') }));
        if (calls.length) return calls;
    }
    if (usableTool(result.command, isOwner))
        return [{ command: String(result.command), args: String(result.args ?? '') }];
    return [];
}

export async function runAgentLoop({
    intent,
    text,
    history,
    userCtx,
    toolCtx = {},
    notify = async () => {},
    options = {}
}) {
    const cfg = { ...DEFAULTS, ...options };
    const isOwner = !!userCtx?.isOwner;
    const maxSteps = isOwner ? cfg.maxSteps : Math.min(cfg.maxSteps, cfg.maxStepsUser);
    const timeoutMs = isOwner ? cfg.timeoutMs : Math.min(cfg.timeoutMs, cfg.timeoutMsUser);
    const scratch = [];
    const steps = [];
    const seen = new Map();
    const deadline = Date.now() + timeoutMs;
    const runCtx = { ...toolCtx, isOwner, lang: userCtx?.lang || toolCtx.lang, llm: true, tainted: false };
    let lastOutput = '';
    let refusalRetries = 0;

    let result = await intent(text, history, userCtx, scratch);

    const runOne = async call => {
        const flags = getToolFlags(call.command);
        const key = `${call.command.toLowerCase()}\n${call.args}`;
        const count = (seen.get(key) || 0) + 1;
        seen.set(key, count);

        let ok = true;
        let output;
        if (count > cfg.maxRepeat) {
            ok = false;
            output =
                'This exact call was already made several times with the same arguments. Change the arguments or the approach, or give the final answer.';
        } else if (runCtx.tainted && flags.dangerous) {
            ok = false;
            output = TAINT_NOTE;
        } else {
            try {
                output = await runAgentTool(call.command, call.args, runCtx);
            } catch (e) {
                ok = false;
                output = e.message;
            }
        }
        return { ...call, ok, flags, output: redactSecrets(clip(output, cfg.maxChars)) };
    };

    for (;;) {
        const calls = extractCalls(result, isOwner, cfg.maxParallel);
        if (!calls.length) {
            if (steps.length && refusalRetries < 1 && isRefusal(result)) {
                refusalRetries++;
                scratch.push({
                    role: 'assistant',
                    content: JSON.stringify({ command: 'chat', message: clip(String(result.message || ''), 300) })
                });
                scratch.push({ role: 'user', content: REFUSAL_NOTE });
                result = await intent(text, history, userCtx, scratch);
                continue;
            }
            break;
        }

        const remaining = maxSteps - steps.length;
        if (remaining <= 0 || Date.now() > deadline) {
            scratch.push({ role: 'user', content: LIMIT_NOTE });
            result = await intent(text, history, userCtx, scratch);
            if (extractCalls(result, isOwner).length) {
                result = { ...result, command: 'chat', args: '', message: '', messages: [], tools: [] };
            }
            break;
        }

        const batch = calls.slice(0, remaining);
        await notify({
            phase: 'running',
            steps: [...steps],
            pending: batch.map(c => ({ command: c.command, args: redactSecrets(c.args) })),
            maxSteps
        });

        const parallel = batch.length > 1 && batch.every(c => getToolFlags(c.command).parallelSafe);
        let outs = [];
        if (parallel) {
            outs = await Promise.all(batch.map(runOne));
            if (outs.some(o => o.flags.untrusted)) runCtx.tainted = true;
        } else {
            let halted = false;
            for (const call of batch) {
                if (halted) {
                    outs.push({ ...call, ok: false, flags: {}, output: SKIP_NOTE });
                    continue;
                }
                const out = await runOne(call);
                if (out.flags.untrusted) runCtx.tainted = true;
                if (!out.ok) halted = true;
                outs.push(out);
            }
        }

        for (const o of outs)
            steps.push({
                command: o.command,
                args: redactSecrets(o.args),
                ok: o.ok,
                detail: redactSecrets(describeToolStep(o.command, o.args, o.output, o.ok))
            });
        lastOutput = outs[outs.length - 1].output;
        await notify({ phase: 'updated', steps: [...steps], pending: [], maxSteps });

        scratch.push({
            role: 'assistant',
            content: JSON.stringify(
                batch.length > 1
                    ? { command: 'chat', tools: batch.map(c => ({ command: c.command, args: redactSecrets(c.args) })) }
                    : { command: batch[0].command, args: redactSecrets(batch[0].args) }
            )
        });
        const blocks = outs.map(
            o =>
                `[TOOL_RESULT ${o.command} ${o.ok ? 'ok' : 'error'}${o.flags.untrusted ? ' untrusted' : ''}]\n${o.output}\n[/TOOL_RESULT]`
        );
        scratch.push({ role: 'user', content: `${blocks.join('\n')}\n${CONTINUE_NOTE}` });

        result = await intent(text, history, userCtx, scratch);
    }

    if (steps.length && isRefusal(result)) {
        result = { ...result, message: emptyFallback(lastOutput), messages: [] };
    } else if (steps.length && result.isError) {
        const note = lastOutput ? `\n\nOutput tool terakhir:\n${clip(lastOutput, 1500)}` : '';
        result = { ...result, message: `${String(result.message || '').trim()}${note}` };
    } else if (steps.length && result.command === 'chat') {
        const hasText =
            String(result.message || '').trim() || (result.messages || []).some(x => String(x || '').trim());
        if (!hasText) result = { ...result, message: emptyFallback(lastOutput) };
    }

    if (Array.isArray(result.tools) && result.tools.length) result = { ...result, tools: [] };
    if (steps.length) await notify({ phase: 'done', steps: [...steps], pending: [], maxSteps });

    return { result, steps, tainted: runCtx.tainted };
}
