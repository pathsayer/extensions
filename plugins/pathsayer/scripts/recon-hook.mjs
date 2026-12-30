#!/usr/bin/env node
// THE ONE command-hook adapter, replacing every mcp_tool recon entry.
//
//   node recon-hook.mjs            (no arguments — 2026-09-08)
//
// hooks.json carries NO behavior: one bare entry per harness event + matcher. This script reads
// the harness's own `hook_event_name` and `tool_name` from stdin and decides what to do. Until
// 2026-09-08 the entry passed `--lane <name> "<label>"` (args-claimed labeling, Gary 2026-07-19):
// two entries on PostToolUse:Bash were two node processes per Bash call, the authored label had
// drifted three ways in the ledger under one surface, and every hooks.json edit re-prompts every
// Codex user to re-trust the set. The 07-19 concern — never INFER the label — is met by
// reading the harness's declaration; any argv is ignored (a stale hooks.json in a running session
// must not change behavior).
//
// Shapes by (event, tool): PreToolUse:Edit|Write|apply_patch → edit; PreToolUse:Agent|Task|
// spawn_agent → task; PreToolUse:Bash → bash; UserPromptSubmit → prompt; PostToolUse:Read → read;
// PostToolUse:Bash → the FORK: a `git commit` walks (deep recon on a commit — the diff is the
// fire), anything else serves the output; SessionStart / PreCompact → epoch. Anything else: nothing.
//
// The ledger surface is the RAW harness label (`PreToolUse:Edit`, `PostToolUse:Bash`, …,
// 2026-09-08): what fired, never a name of ours. A Codex edit is therefore `PreToolUse:apply_patch`, its
// own value; a Codex read is a `PostToolUse:Bash` (it has no read tool).
//
// Flow (serve shapes): stdin hook JSON → surface-carrying /api/recon body → hookauth bearer
// (cache-or-redeem; unarmed → silent no-op, the mint hook arms) → POST → the server's
// hookSpecificOutput envelope passes through to stdout VERBATIM. Both harnesses share the stdin
// field names (measured: Claude 2.1.223 live probe + Codex 0.147.0 via a live Codex probe); Codex
// additionally sends turn_id, and its apply_patch fires extract spans from the patch grammar with
// the PRE-IMAGE as the region pin (recon matches what the code IS).
//
// Epoch (S3, ruled 2026-08-16): PreCompact and SessionStart(source=compact) bump the LOCAL
// counter (hookauth.bumpEpoch — same dir + lock as the ticket cache) and NEVER cross the network.
// SubagentStop bumps nothing: the retired MCP op's closeContext freed server-isolate memory — a
// concern this design does not have — and bumping the shared per-session counter there would
// clear MAIN's suppression on every subagent exit.
//
// FAIL-OPEN everywhere: no bearer, transport error, non-200, malformed response → exit 0,
// no stdout, the turn is never blocked.
//
// Deep recon on a commit (2026-09-01, PostToolUse:Bash): when the command was a `git commit` and a
// commit landed just now, this adapter runs `git show HEAD -U3` in the hook's cwd and posts the
// diff; the server walks it (the same recon_walk the MCP op runs) and answers the header + checks.
// The model never carries the diff (the 07-22 premise that "a hook cannot run git diff" was true
// of a templated hook, not of this script), and the walk lands in the ledger under the session,
// not 'anon'. Its one exception to fail-open silence: a commit is never silently unchecked — when
// the walk cannot be served (not armed, server down, a very large diff) the adapter emits the
// DIRECTIVE instead, and the model walks it itself. A commit command that did not land (rejected,
// nothing to commit) is silence — a commit is never served as if its summary were code.
import { dirname } from 'node:path';

import { getBearer, dropBearer, readEpoch, bumpEpoch, detectHarness, hasRunOut, heldSecrets, isCodexCloud, isRemoteHarness, sendHeaders } from './lib/hookauth.mjs';
import { hostOf, isThere, severalServers, shipperFor, tabServer } from './lib/shipper.mjs';
import { maskString } from './lib/mask.mjs';
import { git, branchOf, rootOf, rootStateOf, displayNameOf, toplevelOf } from './lib/checkout.mjs';
export { branchOf, rootOf, toplevelOf };
import { healQuietly } from './lib/self-heal.mjs'; // a frozen session runs current code: forward the older builds beside this one
healQuietly(import.meta.url);
import { DIRECTIVE, cdTargetOf, commitDirOf, isGitCommit } from './commit.mjs';
import { pluginSuffix, stampNoticed } from './lib/registered.mjs';
// the server-told release (2026-09-16): decide + the detached updater, and the once-per-session
// stderr line for a harness or root that cannot update itself
import { decideUpdate, spawnUpdater } from './lib/self-update.mjs';
import { originDir as hookOriginDir, stateDir as hookStateDir } from './lib/hookauth.mjs';
// 2026-09-23 — a session in a constellation RUN: the start ref at SessionStart, the handshake
// and the task card (and a predecessor's bundle) on the first prompt (lib/task-run.mjs)
import { applyBundle, taskRunHarnessOf, taskRunLineOf, fetchBundle, handshake, loadTaskRun, renderTask, saveTaskRun, startRefOf } from './lib/task-run.mjs';

/** The shallow-clone rule (2026-09-16) — the repo fields a fire sends for a cwd: the root when the
 *  checkout knows it; under a SHALLOW clone (the root would have been the depth boundary, and the
 *  server's coverage gate silenced the fire on a repo that does not exist) `root_known: false` and
 *  the display (org/repo from the origin remote) the server resolves the root from. Absent when
 *  there is no repo (fail-open). */
function repoFieldsOf(cwd) {
  const st = rootStateOf(cwd);
  if (st.root) return { repo_root: st.root };
  if (st.known) return {};
  const display = displayNameOf(cwd);
  return { root_known: false, ...(display ? { repo_display: display } : {}) };
}

// (The plugin's baked origin, bakedOrigin(), went 2026-11-27: the plugin carries no server of its
// own — the session's shipper names it, lib/shipper.mjs.)

/** x-pathsayer-plugin: `<harness>/<version>` — the build stamp from the plugin's own
 *  plugin.json (build.mjs writes it), the harness from the same detector that anchors shipping.
 *  Null when either is unknown (never guess a surface); the server then simply records nothing.
 *  2026-09-10: `suffix` is `;registered=<v>;hooks=<same|stale>` (lib/registered.mjs) — what the
 *  SESSION registered beside what RAN, since a frozen session forwarded to this build (self-heal)
 *  reports this build's version; empty when unknown, and an old server ignores nothing it cannot
 *  read because the bare form comes first. */
export function pluginTag(env, payload, version, suffix = '') {
  const { harness } = detectHarness(env, payload);
  if (!harness || typeof version !== 'string' || version === '') return null;
  return `${harness}/${version}${typeof suffix === 'string' ? suffix : ''}`;
}

/** The plugin directory this entry runs from — the REAL file's, after any forwarder. */
async function pluginRootDir() {
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
}

async function bakedPluginVersion() {
  try {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const pj = JSON.parse(readFileSync(path.join(await pluginRootDir(), '.claude-plugin/plugin.json'), 'utf8'));
    return typeof pj.version === 'string' ? pj.version : null;
  } catch {
    return null;
  }
}

/** The server-told release (2026-09-16): compare `{ current, required }` with the build that ran
 *  and, behind, hand the update to a detached child (the hook never waits). A harness or root that
 *  cannot update itself is told so on stderr once per session, only under `required`. Never throws,
 *  never costs the fire more than a stat. */
async function maybeUpdate(release, { origin, sessionId, payload }) {
  try {
    if (!release || typeof release !== 'object') return;
    const running = await bakedPluginVersion();
    const root = await pluginRootDir();
    const { harness } = detectHarness(process.env, payload);
    const d = decideUpdate({ running, current: release.current ?? null, required: release.required ?? null, root, harness });
    if (!d) return;
    if (d.target) {
      spawnUpdater({ target: d.target, running, originDir: hookOriginDir({ origin }), stateDir: hookStateDir({ origin, sessionId }), forced: d.forced === true, ...(d.verbs ? { verbs: d.verbs } : {}) }); // 2026-09-21 — the harness's own verbs
      return;
    }
    if (d.notice) {
      const { existsSync, writeFileSync } = await import('node:fs');
      const path = await import('node:path');
      const once = path.join(hookStateDir({ origin, sessionId }), 'update-notice');
      if (existsSync(once)) return;
      try { writeFileSync(once, `${new Date().toISOString()}\n`); } catch { /* best-effort */ }
      process.stderr.write(`Pathsayer: ${d.notice}\n`);
    }
  } catch { /* the release is never the fire's cost */ }
}

/** SessionStart asks: GET /api/plugin/release (public, two seconds) and compare. */
async function askRelease(origin, ctx) {
  let release = null;
  try {
    const res = await fetch(`${origin}/api/plugin/release`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) release = await res.json().catch(() => null);
  } catch { release = null; }
  if (release) await maybeUpdate(release, ctx);
}

/** The measured apply_patch grammar: per file-header, collect the body; the pre-image is the
 *  context (' ') + removed ('-') lines — never the authored ('+') side. */
export function extractPatchSpans(patch) {
  if (typeof patch !== 'string') return [];
  const spans = [];
  let file = null;
  let body = [];
  const flush = () => {
    if (!file || body.length === 0) return;
    const pre = body.filter((l) => (l.startsWith(' ') || (l.startsWith('-') && !l.startsWith('---')))).map((l) => l.slice(1));
    spans.push({ file, pre: pre.join('\n') });
  };
  for (const line of patch.split(/\r?\n/)) {
    const m = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    if (m) { flush(); file = m[1]; body = []; } else if (file) body.push(line);
  }
  flush();
  return spans;
}

/** The RAW surface (2026-09-08): the harness's event, and its tool when the event has one —
 *  `PreToolUse:Edit`, `PostToolUse:Bash`, `UserPromptSubmit`. Null when the payload names no event. */
export function surfaceOf(p) {
  const ev = typeof p?.hook_event_name === 'string' && p.hook_event_name ? p.hook_event_name : null;
  if (!ev) return null;
  const tool = typeof p?.tool_name === 'string' && p.tool_name ? p.tool_name : null;
  return tool ? `${ev}:${tool}` : ev;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'apply_patch']);
const AGENT_TOOLS = new Set(['Agent', 'Task', 'spawn_agent']); // OQ1: Claude Code renamed Task → Agent; Codex serializes spawn_agent (alias Agent)

/** What this fire DOES, from the payload alone (2026-09-08): a serve shape, `commit` (the
 *  PostToolUse:Bash fork on a `git commit`), `epoch`, or null (nothing — silence). */
export function shapeOf(p) {
  const ev = p?.hook_event_name;
  const tool = p?.tool_name;
  if (ev === 'UserPromptSubmit') return 'prompt';
  if (ev === 'PreCompact' || ev === 'SessionStart') return 'epoch';
  if (ev === 'PreToolUse') {
    if (EDIT_TOOLS.has(tool)) return 'edit';
    if (AGENT_TOOLS.has(tool)) return 'task';
    if (tool === 'Bash') return 'bash';
    return null;
  }
  if (ev === 'PostToolUse') {
    if (tool === 'Read') return 'read';
    if (tool === 'Bash') return isGitCommit(p?.tool_input?.command) ? 'commit' : 'bash-post';
    return null;
  }
  return null;
}

/** Build the surface-carrying /api/recon body for a serve shape, or null when the fire has
 *  nothing to say (fail-open silence). Pure — the rig drives it via the spawned script. */
export function buildFire(lane, p) {
  const t = p.tool_input ?? {};
  const branch = branchOf(p.cwd);
  const repoFields = repoFieldsOf(p.cwd);
  const checkouts = checkoutsFor(p);
  const base = {
    // A WRITE NAMES ITS OWN CHECKOUT: the checkout + root commit of the cwd AND of
    // what this tool is about to write (an Edit/Write's file's parent, a Bash `cd`/`-C` target),
    // asked of git at the write, in the directory. The server records the pairs beside the chain
    // demand so the mint places the file the first time. Absent when no repo answers (fail-open).
    ...(checkouts.length > 0 ? { checkouts } : {}),
    surface: surfaceOf(p),
    ...(typeof p.session_id === 'string' && p.session_id ? { session_id: p.session_id } : {}),
    ...(typeof p.prompt_id === 'string' && p.prompt_id ? { prompt_id: p.prompt_id } : {}),
    // measured: absent on main-session fires, present in subagent context — pass through.
    ...(typeof p.agent_id === 'string' && p.agent_id ? { agent_id: p.agent_id } : {}),
    // the checkout's branch, so the since line can say where a write happened when
    // that is not where this terminal stands. Absent when there is none to read (fail-open).
    ...(branch ? { branch } : {}),
    // the repo's root, so the server can DEMAND this branch's chain now, before
    // any transcript of this session is ingested. Absent when there is no repo (fail-open);
    // `root_known: false` + `repo_display` under a shallow clone (the shallow-clone rule (R2)).
    ...repoFields,
  };
  if (lane === 'edit') {
    if (p.tool_name === 'apply_patch') {
      const spans = extractPatchSpans(String(t.command ?? t.input ?? t.patch ?? ''));
      if (spans.length === 0) return null;
      const code_spans = [];
      for (const s of spans) {
        code_spans.push({ file: s.file, code: '*' });
        if (s.pre) code_spans.push({ file: s.file, code: s.pre });
      }
      return { ...base, code_spans };
    }
    const file = t.file_path;
    if (typeof file !== 'string' || !file) return null;
    const code_spans = [{ file, code: '*' }];
    // Write fires carry no old_string — file scope only, exactly what the unresolved
    // ${tool_input.old_string} template degraded to under foldCodeSpans (parity preserved).
    if (typeof t.old_string === 'string' && t.old_string.length > 0) code_spans.push({ file, code: t.old_string });
    return { ...base, code_spans };
  }
  if (lane === 'task') return typeof t.prompt === 'string' && t.prompt ? { ...base, query: t.prompt } : null;
  if (lane === 'bash') return typeof t.command === 'string' && t.command ? { ...base, query: t.command } : null;
  if (lane === 'prompt') return typeof p.prompt === 'string' && p.prompt ? { ...base, query: p.prompt } : null;
  if (lane === 'read') {
    const file = t.file_path;
    if (typeof file !== 'string' || !file) return null;
    const content = p.tool_response?.file?.content; // measured stdin shape (Read)
    const code_spans = [{ file, code: '*' }];
    if (typeof content === 'string' && content.length > 0) code_spans.push({ file, code: content });
    return { ...base, code_spans };
  }
  if (lane === 'bash-post') {
    const r = p.tool_response ?? {};
    // measured stdin shapes: Claude sends {stdout, stderr} (stderr rides too — test runners
    // put their FAIL lines there); Codex 0.147.0 sends ONE merged plain string. Codex reads
    // files via shell, so this string IS its read lane's substrate.
    const output = typeof r === 'string' ? r : [r.stdout, r.stderr].filter((x) => typeof x === 'string' && x.length > 0).join('\n');
    const q = typeof t.command === 'string' && t.command ? t.command : undefined;
    if (!q && !output) return null;
    return { ...base, ...(q ? { query: q } : {}), ...(output ? { output } : {}) };
  }
  return null;
}

/** A commit counts as "just landed" when HEAD's committer time is within this window of now —
 *  the hook fires right after the command; an older HEAD means the command did not commit
 *  (rejected by a pre-commit hook, nothing to commit, --dry-run). */
const FRESH_COMMIT_S = 300;
/** Past this the diff is not posted (a walk over it would be the skill's "very large commit"
 *  shortcut territory) — the DIRECTIVE goes out instead and the model walks what matters. */
const DIFF_MAX_BYTES = 1_000_000;

// (git · branchOf · rootOf · toplevelOf live in lib/checkout.mjs since 2026-09-15 — the cloud courier
// anchors a shipped session with the same helpers the fires use.)

/** The checkouts a fire names: the cwd's, and the one under whatever the tool is
 *  about to write — an Edit/Write/MultiEdit/NotebookEdit's file's parent, a Bash command's
 *  `cd …`/`-C` target (the commit hook's own resolution). Each pair is git's answer at the write:
 *  `{ root: <toplevel>, anchor: <root commit> }`, one per distinct checkout, the cwd's first.
 *  A directory git does not hold names nothing; the list is empty when nothing answers. */
export function checkoutsFor(p) {
  const t = p.tool_input ?? {};
  const cwd = typeof p.cwd === 'string' && p.cwd ? p.cwd : null;
  const dirs = [];
  if (cwd) dirs.push(cwd);
  const file = typeof t.file_path === 'string' && t.file_path ? t.file_path : typeof t.notebook_path === 'string' && t.notebook_path ? t.notebook_path : null;
  if (file) dirs.push(dirname(file));
  if (typeof t.command === 'string' && t.command && cwd) {
    const target = cdTargetOf(t.command, cwd); // the `cd …` / `-C` target, commit or not
    if (target && target !== cwd) dirs.push(target);
  }
  const out = [];
  const seen = new Set();
  for (const d of dirs) {
    const root = toplevelOf(d);
    if (!root || seen.has(root)) continue;
    const anchor = rootOf(d);
    if (!anchor) continue;
    seen.add(root);
    out.push({ root, anchor });
  }
  return out;
}

/** Deep recon on a commit — the fire: `null` = nothing to do (not a commit; no commit landed);
 *  `{ fallback: true }` = a commit landed but its diff is not postable (too large / unreadable)
 *  — emit the DIRECTIVE; otherwise the surface-carrying body with the diff, verbatim. The
 *  surface is the door it came through (PostToolUse:Bash); the diff is what says "walk". */
export function buildCommitFire(p) {
  const t = p.tool_input ?? {};
  if (!isGitCommit(t.command)) return null;
  // the repository the COMMAND named (a `cd`, a `-C`), never assumed to be the hook's cwd — in a
  // shared checkout with worktrees that is another tab's repository (2026-09-08); an unresolvable
  // target is the directive, not a guess
  const cwd = commitDirOf(t.command, typeof p.cwd === 'string' && p.cwd ? p.cwd : process.cwd());
  if (cwd === null) return { fallback: true };
  let sha, committedAt;
  try {
    const [h, ct] = git(cwd, ['log', '-1', '--format=%H %ct']).trim().split(' ');
    sha = h; committedAt = Number(ct);
  } catch { return null; } // not a repo, or no commits — nothing landed
  if (!sha || !Number.isFinite(committedAt) || Date.now() / 1000 - committedAt > FRESH_COMMIT_S) return null;
  let diff;
  try { diff = git(cwd, ['show', 'HEAD', '-U3', '--format=', '--no-color', '--no-ext-diff']); } catch { return { fallback: true }; }
  if (!diff.trim()) return null; // a merge or an empty commit — nothing to walk
  if (diff.length > DIFF_MAX_BYTES) return { fallback: true };
  const branch = branchOf(cwd);
  const checkouts = checkoutsFor(p); // the commit names its checkout (cwd + the `cd` target)
  return {
    surface: surfaceOf(p),
    // the walk's marks know where the reader stands, and the fire demands the chain
    ...(branch ? { branch } : {}),
    ...repoFieldsOf(cwd),
    ...(checkouts.length > 0 ? { checkouts } : {}),
    ...(typeof p.session_id === 'string' && p.session_id ? { session_id: p.session_id } : {}),
    ...(typeof p.prompt_id === 'string' && p.prompt_id ? { prompt_id: p.prompt_id } : {}),
    ...(typeof p.agent_id === 'string' && p.agent_id ? { agent_id: p.agent_id } : {}),
    commit: sha,
    diff,
  };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

/** SessionStart (2026-09-23): record the ref this checkout started from, once per session, so a
 *  later run's bundle has its base — FETCH_HEAD in a cloud clone, the reflog's first entry in
 *  a worktree. Every session pays one `rev-parse`; a session that never binds a run never
 *  reads it again. Never throws. */
function recordStart(payload, ctx) {
  try {
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
    if (loadTaskRun(ctx)?.start_ref) return;
    const ref = startRefOf(cwd);
    if (ref) saveTaskRun(ctx, { start_ref: ref, start_cwd: cwd });
  } catch { /* fail-open */ }
}

/** The first-prompt hook's run half (2026-09-23): match `pathsayer-task-run: <id>` on the RAW
 *  prompt's first line, keep it, and present it to the server until the server confirms. Bound →
 *  the task card (and, for a successor, the predecessor's bundle applied first) is the context
 *  this fire adds. Answered stop → one line that says so, and the id is never presented again.
 *  Unreachable → nothing now; the next prompt presents it again. Null when this session names no
 *  run, or is already bound — the ordinary fire. Never throws. */
async function taskRunPrompt(payload, ctx) {
  try {
    const lineId = taskRunLineOf(payload.prompt);
    let st = loadTaskRun(ctx);
    if (lineId && st?.task_run_id !== lineId) st = saveTaskRun(ctx, { task_run_id: lineId, bound: false, refused: false });
    if (!st?.task_run_id || st.bound === true || st.refused === true) return null;
    const tok = await getBearer({ origin: ctx.origin, sessionId: ctx.sessionId });
    if (!tok || (!tok.token && tok.source !== 'remote')) return null;
    const headers = sendHeaders(tok, ctx.origin);
    const harness = taskRunHarnessOf(process.env, payload);
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
    const r = await handshake({ origin: ctx.origin, headers, taskRunId: st.task_run_id, sessionId: ctx.sessionId, cwd, harness });
    if (r.bound !== true) {
      if (r.reason === 'stop') {
        saveTaskRun(ctx, { refused: true });
        return `Pathsayer: this session is not the run it names (${st.task_run_id}). Stop — do no work on it.`;
      }
      return null; // unreachable or refused: presented again on the next prompt
    }
    saveTaskRun(ctx, { bound: true, harness, cwd, ...(typeof r.wait_s === 'number' ? { wait_s: r.wait_s } : {}) });
    const lines = [];
    if (typeof r.bundle_key === 'string' && r.bundle_key) {
      const bytes = await fetchBundle({ origin: ctx.origin, headers, key: r.bundle_key });
      const a = bytes ? applyBundle({ cwd, bytes }) : { ok: false, reason: 'fetch' };
      lines.push(a.ok
        ? `Pathsayer: the predecessor's work (${a.commits} commit(s)) is applied in this checkout; continue from it.`
        : `Pathsayer: the predecessor's bundle could not be applied here (${a.reason}); continue from the base.`);
    }
    const task = r.card?.task;
    if (task && typeof task === 'object') lines.push(renderTask(task));
    return lines.length > 0 ? lines.join('\n\n') : null;
  } catch { return null; }
}

async function main() {
  // argv is IGNORED (2026-09-08): the payload decides. A running session may still hold a
  // pre-2026-09-08 hooks.json that passes `--lane x "label"`; the behavior must not depend on it.
  const payload = await readStdin().catch(() => ({}));
  const lane = shapeOf(payload);
  if (!lane) return; // an event or tool this adapter has no behavior for — silence
  // 2026-11-27 — the session's hooks go where its transcript goes: the server of the tray that ships
  // it (lib/shipper.mjs). Nothing ships it → no request on any lane, no line, no directive.
  const shipper = shipperFor({
    transcriptPath: typeof payload.transcript_path === 'string' && payload.transcript_path ? payload.transcript_path : null,
    cwd: typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd(),
    harness: detectHarness(process.env, payload).harness,
    before: tabServer(payload.session_id || 'default'),
  });
  if (!shipper.origin || !(await isThere(shipper))) return;
  // In a cloud environment the plugin is its own shipper: its sharing admits the session or not, and
  // until it has said so nothing is sent (ship.mjs cloudConsent — one bytes-free declaration per
  // session, at its start or its first fire). Refused: the first prompt says so once to the person.
  if (isRemoteHarness(process.env) || isCodexCloud(process.env)) { // however its server was named (an older environment sets PATHSAYER_ORIGIN)
    const { cloudConsent, markConsentTold } = await import('./ship.mjs');
    const c = await cloudConsent(payload, process.env);
    if (c.state !== 'admitted') {
      if (c.state === 'refused' && lane === 'prompt' && !c.told) {
        markConsentTold(c.ctx);
        process.stdout.write(JSON.stringify({ systemMessage: 'Pathsayer: sharing is not enabled for this cloud environment and repo, so nothing is sent. Turn it on from the cloud device\'s Sharing settings in the Pathsayer web app.' }));
      }
      return;
    }
  }
  const origin = shipper.origin;
  const sessionId = (typeof payload.session_id === 'string' && payload.session_id) || 'default';
  if (lane === 'epoch') {
    const ev = payload.hook_event_name;
    if (ev === 'PreCompact' || (ev === 'SessionStart' && payload.source === 'compact')) {
      await bumpEpoch({ origin, sessionId });
      return; // a compaction: the epoch bump and nothing else
    }
    // the server-told release (2026-09-16): a session's start (startup · resume · clear · fork)
    // asks which build is current and, behind, hands the update to a detached child. Two seconds
    // inside SessionStart's five; nothing on stdout; every other lifecycle fire stays nothing.
    if (ev === 'SessionStart') {
      recordStart(payload, { origin, sessionId }); // the run's base, should this session bind one
      await askRelease(origin, { origin, sessionId, payload });
    }
    return;
  }
  const commit = lane === 'commit';
  // the run card (2026-09-23): the first prompt's handshake, before the recon fire — what it
  // returns rides this fire's context whether or not the recon serve answers
  const card = lane === 'prompt' ? await taskRunPrompt(payload, { origin, sessionId }) : null;
  // the commit walk's failure shape is the DIRECTIVE, not silence (a commit is never silently
  // unchecked); every other shape fails to silence — except a card, which is never dropped
  const fallback = () => {
    if (commit) return process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: DIRECTIVE } }));
    if (card) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: card } }));
  };
  const fire = commit ? buildCommitFire(payload) : buildFire(lane, payload);
  if (!fire) { if (card) fallback(); return; } // nothing to fire (a commit that did not land stays silent); a card still goes out
  if (fire.fallback === true) return fallback();
  const tok = await getBearer({ origin, sessionId });
  // not armed yet — the mint hook arms; the next fire serves. The cloud rung (source remote) has no
  // token of its own and sends BARE: the environment's proxy attaches the credential.
  if (!tok || (!tok.token && tok.source !== 'remote')) return fallback();
  if (hasRunOut(tok)) return fallback(); // 2026-12-26 — a laptop just awake: the tray has the next one in a moment
  fire.epoch = readEpoch({ origin, sessionId }); // S3-B: the client-declared counter rides every serve
  let body = null;
  let suffix = ''; // hoisted: the notice stamp below reads what this fire declared
  try {
    // declare the plugin build (last-seen per account+harness on the server; the
    // /admin fleet reads it). Absent when harness or version is unknown — never guessed.
    // 2026-09-10 — and what the SESSION registered (CLAUDE_PLUGIN_ROOT) beside what ran, with
    // whether its frozen event set still matches this build's; the ledger keeps both.
    try { suffix = pluginSuffix(process.env, await pluginRootDir()); } catch { suffix = ''; }
    const tag = pluginTag(process.env, payload, await bakedPluginVersion(), suffix);
    const res = await fetch(`${origin}/api/recon`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...sendHeaders(tok, origin), ...(tag ? { 'x-pathsayer-plugin': tag } : {}) },
      // the mask (2026-09-17): the ONE serialized body is masked at the door — output, query,
      // code_spans and the diff in one pass; the bearer header above is never masked
      body: maskString(JSON.stringify(fire), heldSecrets({ origin })),
      // a walk is seconds, not the serve's sub-second (measured 2026-09-01: 0.4–0.6 s warm on
      // 37–53 nodes after the speed fixes; the absence miner and a large diff can add more)
      signal: AbortSignal.timeout(commit ? 25_000 : 7000),
    });
    // 401 means the grant behind the machine bearer is gone (S0's gate): a CACHED bearer is
    // dropped so the next prompt's mint hook re-arms; a tray-sourced or env-sourced token is
    // never ours to delete (the tray owns its file; the environment set the variable) — the
    // fire just falls back. Every other failure keeps everything — a hiccup is not a revoke.
    if (res.status === 401) { if (tok.source === 'cache') await dropBearer({ origin }); return fallback(); }
    if (!res.ok) return fallback();
    body = await res.json().catch(() => null);
  } catch {
    // no answer: the status line says so, on a person's message alone, and the turn goes on
    if (lane === 'prompt') await import(new URL('./lib/status.mjs', import.meta.url)).then((m) => m.writeState(sessionId, `${hostOf(origin)} isn't answering`)).catch(() => {});
    return fallback();
  }
  if (!body?.hookSpecificOutput) return fallback();
  // 2026-08-23 — the statusline sidecar: ours, never the harness's. Used for the bar, then
  // STRIPPED so the stdout envelope stays verbatim (the parity contract below).
  const sidecar = body.pathsayer ?? null;
  if (sidecar) delete body.pathsayer;
  // the run card leads the served context (2026-09-23): the task before the recon
  if (card) {
    const served = body.hookSpecificOutput.additionalContext;
    body.hookSpecificOutput.additionalContext = typeof served === 'string' && served.length > 0 ? `${card}\n\n${served}` : card;
  }
  // the server-told release (2026-09-16): every served lane compares the sidecar's release with
  // the build that ran, at no extra request; behind → the detached updater. Never on stdout.
  if (sidecar && sidecar.plugin && typeof sidecar.plugin === 'object') await maybeUpdate(sidecar.plugin, { origin, sessionId, payload });
  // the reload notice (2026-09-16): this fire carried `notice=due` and the server served a prompt
  // reply — the line was spoken for this frozen root; stamp it so no session on this root asks
  // again (a tool-lane fire reports but never stamps: the line is spoken on the prompt lane only).
  if (lane === 'prompt' && suffix.includes(';notice=due')) stampNoticed(process.env, { ran: await bakedPluginVersion() });
  // statusline presence → 2026-08-24 (Gary): EVERY served lane writes the bar from the
  // sidecar (the prompt-only gate retires — the sidecar rides every lane's response and the bar
  // shows files, never attribution text). Silence still paints on the prompt lane only: a dimmed
  // 'silent' on every quiet bash fire would flap the bar. Lazy + fail-open.
  {
    const statusLib = await import(new URL('./lib/status.mjs', import.meta.url)).catch(() => null);
    const text = body.hookSpecificOutput.additionalContext;
    try {
      if (typeof text === 'string' && text.length > 0) statusLib?.writeServe(sessionId, text, { surface: fire.surface, op: commit ? 'walk' : 'serve' }, sidecar, severalServers() ? hostOf(origin) : null);
      // A REFUSED fire says why: the server's silent sidecar carries the reason (no_space — the
      // caller is in no space at all) and the bar reads "no space" rather than "silent".
      // 2026-10-01 (Gary): a prompt lane the server has turned OFF (`silent: 'lane_off'`) paints
      // NOTHING — not a word, not a blank: the bar is not touched, so it keeps the last real serve.
      else if (lane === 'prompt' && sidecar?.silent !== 'lane_off') statusLib?.writeSilent(sessionId, { surface: 'UserPromptSubmit', ...(typeof sidecar?.silent === 'string' ? { status: sidecar.silent } : {}) });
    } catch { /* presence is best-effort */ }
  }
  process.stdout.write(JSON.stringify(body)); // the envelope, verbatim — the parity contract
}

// A hook ends by RETURNING, never by process.exit (2026-09-10, Casey, Windows): on Node 24.15.0
// for Windows a fetch() followed by an exit call trips libuv at teardown (`!(handle->flags &
// UV_HANDLE_CLOSING)`, exit 0xC0000409) after the envelope was already written — every fire on
// every lane reported as failed. exitCode + a drained loop exits 0 on every Node; the drain pin in
// windows-exit.test.mjs is what keeps that from becoming a hang.
main()
  .then(() => { process.exitCode = 0; })
  .catch(() => { process.exitCode = 0; }); // fail-open: an adapter error must never block the turn
