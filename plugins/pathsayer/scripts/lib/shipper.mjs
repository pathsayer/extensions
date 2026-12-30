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
//   3. A tray file that lists this session's pair → its server. An installed tray before a dev one, which says `dev`; the
//      newest mint among equals. A tab an installed tray has served never goes on to a dev one (`before`).
//   4. THE ROLLOUT: the ONE token file on this machine an older tray wrote (no list) → that server
//      takes every session, as before, until its tray updates; two such files → none (no guess).
//   5. None — `why` says which: no repo here, or nothing shares it.
// The plugin carries no server of its own: nothing here falls back to a built-in one.
//
// 2026-12-28 — WHICH SERVER, AND NOT ONLY WHERE. A device is connected to one server at a time, and its tray says
// which; only that one's file counts. And an address can lead to another server than it did (a tunnel), so
// whoever sends to a server that has an id asks for it first: `isThere`.
//
// Fail-open like every hook helper: an unreadable file is absent, never a throw.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

import { isCodexCloud, isRemoteHarness, resolveOrigin } from './hookauth.mjs';
import { rootOf } from './checkout.mjs';

const TOKEN_FILE = /^client-token-.+\.json$/;
/** The harnesses a tray's pair can name; a session under any other gets no harness check. */
const PAIR_HARNESSES = new Set(['claude-code', 'codex', 'cowork']);

const plain = (address) => address.replace(/\/+$/, '');

/** The server this device is connected to, from the tray's `~/.pathsayer/servers.json`: `{ cur_server, servers: [{ id?, address }] }`.
 *  `name` is its id, or its address if it has none, as the tray names it everywhere; `several` is whether the device knows
 *  others. Null where no tray says: an older one, or none. */
export function currentServer({ home = homedir() } = {}) {
  try {
    const { cur_server: cur, servers } = JSON.parse(readFileSync(join(home, '.pathsayer', 'servers.json'), 'utf8'));
    const it = servers.find((s) => s.id === cur || s.address === cur);
    return { name: it.id ?? plain(it.address), address: plain(it.address), several: servers.length > 1 };
  } catch { return null; }
}

/** Every tray token file on this machine: `<home>/.config/pathsayer/client-token-*.json`, parsed.
 *  `ships` is the list, or null for a file an older tray (or the headless CLI) wrote. A file with no
 *  token or no origin is not a tray's and is left out. */
export function trayFiles({ home = homedir(), all = false } = {}) {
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
      out.push({ origin: plain(f.origin), token: f.token, minted_at: typeof f.minted_at === 'string' ? f.minted_at : '', ships, ...(typeof f.server === 'string' ? { server: f.server } : {}), ...(f.dev === true ? { dev: true } : {}) });
    } catch { /* torn or not JSON — absent */ }
  }
  const cur = all ? null : currentServer({ home });
  return cur === null ? out : out.filter((f) => (f.server ?? f.origin) === cur.name);
}

/** Is the server the shipper means the one at its address now? It says which it is on its open page, to anyone. One
 *  with no id is known by its address alone. No answer is a no: nothing is sent. */
export async function isThere({ origin, server }) {
  if (!server) return true;
  try {
    const page = await fetch(`${origin}/.well-known/pathsayer`, { signal: AbortSignal.timeout(2000) });
    return (await page.json()).id === server;
  } catch { return false; }
}

/** An installed tray before a dev one, then the newest sign-in. */
export const steadyFirst = (a, b) => Number(a.dev === true) - Number(b.dev === true) || (a.minted_at < b.minted_at ? 1 : a.minted_at > b.minted_at ? -1 : 0);

/** What this tab was last served by: `{ origin, anchor, dev?, on, cur? }`, or null. Kept beside the hooks' other state. */
const tabFile = (sessionId, { home, env }) => join(env.PATHSAYER_HOOK_STATE || join(home, '.pathsayer', 'hook-state'), 'tab-server', String(sessionId).replace(/[^\w.-]/g, '_'));
export function tabServer(sessionId, { home = homedir(), env = process.env } = {}) {
  try { return JSON.parse(readFileSync(tabFile(sessionId, { home, env }), 'utf8')); } catch { return null; }
}
export function keepTabServer(sessionId, it, { home = homedir(), env = process.env } = {}) {
  try {
    const at = tabFile(sessionId, { home, env });
    mkdirSync(join(at, '..'), { recursive: true });
    writeFileSync(at, JSON.stringify(it));
  } catch { /* the next message says it again */ }
}

/** An address as a person reads it. */
export const hostOf = (address) => address.replace(/^https?:\/\//, '');

/** Does this Mac have more than one server to tell apart? Only then is one named where nobody asked. */
export function severalServers({ home = homedir(), env = process.env } = {}) {
  const pinned = env.PATHSAYER_ORIGIN || env.PATHSAYER_BASE;
  const files = trayFiles({ home, all: true });
  return currentServer({ home })?.several === true || files.some((f) => f.dev) || Boolean(pinned && files.some((f) => f.origin !== plain(pinned)));
}

/** Is `path` the folder `tree` or inside it? */
function within(tree, path) {
  const rel = relative(tree, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Who ships the session. `transcriptPath` (a hook's event names it) or, where there is none (the
 *  plugin's server process), `configDir` — the harness's own folder, which is the tray's tree;
 *  `cwd` is the session's folder (its repo's root commit is computed unless `root` is given — `null`
 *  for none); `before` is what served this tab until now (`tabServer`).
 *  → `{ origin, server?, anchor?, dev?, via: 'env' | 'cloud' | 'tray' | 'legacy' }` or `{ origin: null, why, anchor? }`. */
export function shipperFor({ transcriptPath = null, configDir = null, cwd = null, root, harness = null, before = null, env = process.env, home = homedir() } = {}) {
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
      matches.sort(steadyFirst);
      const [it] = matches;
      if (it.dev && before?.anchor === anchor && !before.dev) return { origin: null, why: 'not_shared', anchor };
      return { origin: it.origin, via: 'tray', anchor, ...(it.dev ? { dev: true } : {}), ...(it.server ? { server: it.server } : {}) };
    }
  }
  // the rollout: the one file an older tray wrote (no list) keeps the pre-plan reading for its server
  const legacy = files.filter((f) => f.ships === null);
  if (legacy.length === 1) return { origin: legacy[0].origin, via: 'legacy' };
  return { origin: null, why: anchor ? 'not_shared' : 'no_repo', ...(anchor ? { anchor } : {}) };
}
