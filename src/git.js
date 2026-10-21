// Git helpers. All go through the injected `exec` runner; every query degrades
// to null when git is unavailable or the directory is not a repository.
import { toPosix } from './util.js';

function ok(result) {
  return result && result.code === 0;
}

export async function gitInfo(exec, root) {
  const sha = await exec('git', ['rev-parse', 'HEAD'], { cwd: root });
  if (!ok(sha)) return { available: false, sha: null, dirty: false };
  const status = await exec('git', ['status', '--porcelain'], { cwd: root });
  return {
    available: true,
    sha: sha.stdout.trim().slice(0, 12) || null,
    dirty: ok(status) ? status.stdout.trim().length > 0 : false,
  };
}

export async function gitSubjects(exec, root, limit = 200) {
  const r = await exec('git', ['log', '--no-merges', `--max-count=${limit}`, '--format=%s'], {
    cwd: root,
  });
  if (!ok(r)) return null;
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export async function gitBranches(exec, root, limit = 100) {
  const r = await exec(
    'git',
    ['for-each-ref', `--count=${limit}`, '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/'],
    { cwd: root }
  );
  if (!ok(r)) return null;
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Map of path -> number of commits touching it (within max-count). */
export async function gitChurn(exec, root, limit = 200) {
  const r = await exec('git', ['log', `--max-count=${limit}`, '--numstat', '--format='], {
    cwd: root,
  });
  if (!ok(r)) return null;
  const churn = new Map();
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = line.match(/^\d+\t\d+\t(.+)$/);
    if (m) {
      const p = toPosix(m[1]);
      churn.set(p, (churn.get(p) || 0) + 1);
    }
  }
  return churn;
}
