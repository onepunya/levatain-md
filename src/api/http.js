import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const curlRequest = async (method, url, headers, body) => {
    const args = ['-s', '--max-time', '60', '-X', method];
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
    if (body !== undefined) args.push('--data', JSON.stringify(body));
    args.push(url);
    const { stdout } = await execFileAsync('curl', args, { maxBuffer: 1024 * 1024 * 20 });
    return stdout;
};
