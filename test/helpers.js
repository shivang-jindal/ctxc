// Shared test helpers. All writes go to os.tmpdir(); no network, no git.
import { mkdtemp, cp, rm, readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(HERE, 'fixtures');
export const CLI = join(HERE, '..', 'src', 'cli.js');

/** Copy a fixture mini-repo into a fresh temp dir. Returns its absolute path. */
export async function tempRepo(fixture = 'mini-repo') {
  const dir = await mkdtemp(join(tmpdir(), 'ctxc-test-'));
  const src = join(FIXTURES, fixture);
  await cp(src, dir, { recursive: true });
  return dir;
}

/** Fresh empty temp dir (no fixture). */
export async function tempDir(prefix = 'ctxc-empty-') {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true });
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function writeText(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, 'utf8');
}

export async function listFiles(dir) {
  const out = [];
  async function walk(d, prefix) {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await walk(join(d, entry.name), rel);
      else out.push(rel);
    }
  }
  await walk(dir, '');
  return out.sort();
}

/** In-memory stdio for exercising main(argv, io) directly. */
export function makeIO(cwd) {
  const out = { text: '', err: '' };
  return {
    cwd,
    out,
    stdout: (s) => {
      out.text += s;
    },
    stderr: (s) => {
      out.err += s;
    },
  };
}

export { readFile as readTextFile, stat };
