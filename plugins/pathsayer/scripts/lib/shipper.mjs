// 2026-11-27 — WHO SHIPS THIS SESSION, and so where its hooks and tool calls go.
//
// A session fires only where sharing is enabled: on a laptop that is a tray whose token file lists
// the session's (harness, tree, repo) — the device config's desired rows, which the server lists only
// while enabled AND placed in a space (crawler client_token.rs, `ships`). The answer is that tray's
// server, whose token the ladder then reads (lib/hookauth.mjs, rung 1). With no shipper the plugin
// makes no network call at all.
//
// Read in this order:
//   1. PATHSAYER_ORIGIN (or the legacy PATHSAYER_BASE) — the test rig's pin, and the variable a tray
//      sets on a session it starts for a run (crawler task_run_loop.rs): honoured as before.
//   2. A cloud environment (Claude Code Cloud, Codex Cloud) — the plugin is its own shipper there,
//      and its server is the one its install named (the origin file); none named → none.
//   3. A tray file that lists this session's pair → its server (two listing it → the newest mint).
//   4. THE ROLLOUT: the ONE token file on this machine an older tray wrote (no list) → that server
//      takes every session, as before, until its tray updates; two such files → none (no guess).
//   5. None — `why` says which: no repo here, or nothing shares it.
// The plugin carries no server of its own: nothing here falls back to a built-in one.
//
// Fail-open like every hook helper: an unreadable file is absent, never a throw.
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

import { isCodexCloud, isRemoteHarness, resolveOrigin } from './hookauth.mjs';
import { rootOf } from './checkout.mjs';

const TOKEN_FILE = /^client-token-.+\.json$/;
/** The harnesses a tray's pair can name; a session under any other gets no harness check. */
const PAIR_HARNESSES = new Set(['claude-code', 'codex', 'cowork']);

/** Every tray token file on this machine: `<home>/.config/pathsayer/client-token-*.json`, parsed.
 *  `ships` is the list, or null for a file an older tray (or the headless CLI) wrote. A file with no
 *  token or no origin is not a tray's and is left out. */
export function trayFiles({ home = homedir() } = {}) {
  const dir = join(home, '.config', 'pathsayer');
  let names = [];
  try { names = readdirSync(dir).filter((n) => TOKEN_FILE.test(n)); } catch { return []; }
  const out = [];
  for (const name of names) {
    try {
      const f = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (!f || typeof f.token !== 'string' || f.token === '' || typeof f.origin !== 'string' || f.origin === '') continue;
      const ships = Array.isArray(f.ships)
        ? f.ships.filter((p) => p && typeof p.harness === 'string' && typeof p.tree === 'string' && typeof p.anchor_key === 'string')
        : null;
      out.push({ origin: f.origin.replace(/\/+$/, ''), token: f.token, minted_at: typeof f.minted_at === 'string' ? f.minted_at : '', ships });
    } catch { /* torn or not JSON — absent */ }
  }
  return out;
}

/** Is `path` the folder `tree` or inside it? */
function within(tree, path) {
  const rel = relative(tree, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Who ships the session. `transcriptPath` (a hook's event names it) or, where there is none (the
 *  plugin's server process), `configDir` — the harness's own folder, which is the tray's tree;
 *  `cwd` is the session's folder (its repo's root commit is computed unless `root` is given — `null`
 *  for none). → `{ origin, via: 'env' | 'cloud' | 'tray' | 'legacy' }` or `{ origin: null, why }`. */
export function shipperFor({ transcriptPath = null, configDir = null, cwd = null, root, harness = null, env = process.env, home = homedir() } = {}) {
  const pinned = env.PATHSAYER_ORIGIN || env.PATHSAYER_BASE;
  if (pinned) return { origin: pinned, via: 'env' };
  if (isRemoteHarness(env) || isCodexCloud(env)) {
    const installed = resolveOrigin({ home });
    return installed ? { origin: installed, via: 'cloud' } : { origin: null, why: 'no_server' };
  }
  const files = trayFiles({ home });
  const repoRoot = root === undefined ? (cwd ? rootOf(cwd) : null) : root;
  const anchor = repoRoot ? `repo:${repoRoot}` : null;
  const checkHarness = typeof harness === 'string' && PAIR_HARNESSES.has(harness);
  const inTree = (tree) => {
    if (transcriptPath) return within(tree, transcriptPath);
    if (configDir) return relative(tree, configDir) === '';
    return false;
  };
  if (anchor) {
    const matches = files.filter((f) => f.ships?.some((p) => p.anchor_key === anchor && inTree(p.tree) && (!checkHarness || !PAIR_HARNESSES.has(p.harness) || p.harness === harness)));
    if (matches.length > 0) {
      matches.sort((a, b) => (a.minted_at < b.minted_at ? 1 : a.minted_at > b.minted_at ? -1 : 0));
      return { origin: matches[0].origin, via: 'tray' };
    }
  }
  // the rollout: the one file an older tray wrote (no list) keeps the pre-plan reading for its server
  const legacy = files.filter((f) => f.ships === null);
  if (legacy.length === 1) return { origin: legacy[0].origin, via: 'legacy' };
  return { origin: null, why: anchor ? 'not_shared' : 'no_repo' };
}
