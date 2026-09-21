import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const local = path.resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const child = spawn(existsSync(local) ? local : process.platform === 'win32' ? 'python' : 'python3', process.argv.slice(2), { stdio: 'inherit' });
child.on('error', () => { console.error('Python could not start. Follow the environment setup in README.md.'); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
