// Default process runner (injectable for tests).
import { spawnSync } from 'node:child_process';

export function defaultExec(command, args, { cwd } = {}) {
  try {
    const r = spawnSync(command, args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) return { code: 127, stdout: '', stderr: String(r.error.message) };
    return { code: r.status == null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  } catch (e) {
    return { code: 127, stdout: '', stderr: String((e && e.message) || e) };
  }
}
