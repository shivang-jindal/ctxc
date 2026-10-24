// ctxc watch — debounced rebuilds on filesystem changes.
// Testable: watcher factory and timers are injectable.
import { watch as fsWatch } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

export function defaultWatcherFactory(root, onChange) {
  const cb = (event, filename) => onChange(event, filename == null ? '' : String(filename));
  try {
    return fsWatch(root, { recursive: true }, cb);
  } catch {
    return fsWatch(root, cb);
  }
}

function isInternalPath(filename, root, outDir) {
  if (!filename) return false;
  const norm = filename.replace(/\\/g, '/');
  // .git events are root-relative in every backend
  if (norm.includes('/.git/') || norm.startsWith('.git/') || norm === '.git') return true;
  // outDir may be relative (default .ctx) or absolute (--out C:/x/.ctx) —
  // resolving both sides catches absolute out dirs too, so rebuilding into
  // them doesn't re-trigger the watcher (infinite rebuild loop).
  const abs = isAbsolute(filename) ? filename : resolve(root, filename);
  const outAbs = resolve(root, outDir);
  const rel = relative(outAbs, abs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Start watching. `build()` is called (debounced) after the first change;
 * an initial build is the caller's responsibility.
 * Returns { close }.
 */
export function startWatch({
  root,
  outDir = '.ctx',
  build,
  watcherFactory = defaultWatcherFactory,
  debounceMs = 250,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  log = () => {},
}) {
  let timer = null;
  let building = false;
  let queued = false;

  async function rebuild(reason) {
    if (building) {
      queued = true;
      return;
    }
    building = true;
    try {
      const result = await build();
      const skipped = result && result.skipped ? result.skipped.length : 0;
      log(`rebuilt (${reason}) — ${result.stats.files} files, ${result.stats.symbols} symbols${skipped ? `, ${skipped} skipped` : ''}`);
    } catch (e) {
      log(`rebuild failed: ${(e && e.message) || e}`);
    } finally {
      building = false;
      if (queued) {
        queued = false;
        await rebuild('queued changes');
      }
    }
  }

  const watcher = watcherFactory(root, (event, filename) => {
    if (isInternalPath(filename, root, outDir)) return;
    if (timer) clearTimeoutFn(timer);
    timer = setTimeoutFn(() => {
      timer = null;
      rebuild(filename || event || 'change');
    }, debounceMs);
  });

  return {
    watcher,
    close() {
      if (timer) clearTimeoutFn(timer);
      try {
        watcher.close();
      } catch {
        // already closed
      }
    },
  };
}
