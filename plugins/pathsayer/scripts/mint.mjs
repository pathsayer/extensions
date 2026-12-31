#!/usr/bin/env node
// Pathsayer MINT hook (re-grounded 2026-09-02; the directive retired 2026-09-15). Runs on
// UserPromptSubmit. When this machine holds no client token by any rung of the ladder — the
// signed-in tray's file, PATHSAYER_TOKEN, a cached bearer — it tells the USER so, in one plain line,
// once per machine. It asks nothing of the model.
//
// Until 2026-09-15 it also staged a single-use ticket and injected a directive telling the model
// to call the `mint_client_token` op with it (the only Pathsayer-trusted credential a hook could
// reach was the connector grant, and only the model could present it). Two things ended that: the
// tray now mints and writes the token for the machine, and the plugin's MCP entry is a local proxy
// through which the op has no principal to mint for. A system reminder asking the model to take an
// authentication step is also the exact pattern Codex's and Claude's classifiers flag (measured on
// the 2026-09-13 onboardings). The op and the redeem route stay on the server for plugins that have
// not updated, until the fleet has moved.
//
// Gates: a recognized harness only (unknown surfaces → silent no-op); idempotent — a machine
// with a bearer for this origin is armed, so no directive (once per machine per
// connector, and the bearer lives as long as its grant).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { crawlHome, resolveOrigin, stageTicket, hasBearer, detectHarness } from './lib/hookauth.mjs';
import { currentServer, hostOf, isThere, keepTabServer, shipperFor, tabServer, trayFiles } from './lib/shipper.mjs';
import { healQuietly } from './lib/self-heal.mjs'; // a frozen session runs current code: forward the older builds beside this one
import { STATE } from './lib/places.mjs';
healQuietly(import.meta.url);

// (The plugin's baked origin, bakedOrigin(), went 2026-11-27: the plugin carries no server of its own.)

/** 2026-12-28 — WHICH SERVER THIS IS (Gary: "How will a user track what they expect to be connected to"). Where a device
 *  knows several servers, a session's first prompt says which one it is connected to, and the first one after a switch says the
 *  new one; every other prompt says nothing. To the person alone, as the line below. Codex shows it as Claude Code does
 *  (measured, codex-cli 0.179); a line at a session's start is not shown by Claude Code. */
const TOOLS = { 'claude-code': 'Claude Code', codex: 'Codex', cowork: 'Cowork' };
async function sayWhichServer({ name, address }, payload, harness) {
  const shipper = shipperFor({ transcriptPath: payload.transcript_path || null, cwd: payload.cwd || process.cwd(), harness });
  if (shipper.via === 'env') return null; // a session pinned to a server of its own
  const told = join(process.env.PATHSAYER_HOOK_STATE || join(crawlHome(), ...STATE, 'hook-state'), 'told-server');
  const mine = join(told, String(payload.session_id || 'default').replace(/[^\w.-]/g, '_'));
  let before = null;
  try { before = readFileSync(mine, 'utf8'); } catch { /* the session's first prompt */ }
  if (before === name || (shipper.origin && !(await isThere(shipper)))) return null;
  mkdirSync(told, { recursive: true });
  writeFileSync(mine, name);
  // with no file yet the tray is in the middle of a switch, and what is shared there is not known
  const unshared = shipper.why === 'not_shared' && trayFiles().length > 0 ? ` ${TOOLS[harness] ?? harness}'s work here isn't shared there.` : '';
  return `${before ? 'now ' : ''}connected to ${hostOf(address)}.${unshared}`;
}

/** What changed for recon in this tab since its last message, or null: it went off and why, it is on again, another server
 *  answers, or the tab was opened for a server of its own. The tab's first message only remembers. The status line goes on
 *  saying why it is off. */
async function sayWhatChanged(payload, harness, current) {
  const session = payload.session_id || 'default';
  const where = { transcriptPath: payload.transcript_path || null, cwd: payload.cwd || process.cwd(), harness };
  const before = tabServer(session);
  const now = shipperFor({ ...where, before });
  if (now.via === 'cloud') return null;
  if (now.via === 'env') {
    const { PATHSAYER_ORIGIN: _o, PATHSAYER_BASE: _b, ...rest } = process.env;
    const others = shipperFor({ ...where, env: rest }).origin;
    if (!others || others === now.origin || before?.origin === now.origin) return null;
    keepTabServer(session, { origin: now.origin, on: true });
    return `only this tab is using ${hostOf(now.origin)}.`;
  }
  const cur = current?.name ?? null;
  if (now.origin) {
    if (!(await isThere(now))) return null;
    keepTabServer(session, { origin: now.origin, anchor: now.anchor, dev: now.dev === true, on: true, cur });
    if (before?.anchor !== now.anchor) return null;
    if (!before.on) return `recon is on again, from ${hostOf(now.origin)}.`;
    return before.origin === now.origin || before.cur !== cur ? null : `now connected to ${hostOf(now.origin)}.`;
  }
  // off: only news for the work this tab was served for, and not in the middle of a switch to another server
  if (!before?.anchor || before.anchor !== now.anchor || before.cur !== cur) return null;
  const signedOut = !trayFiles({ all: true }).some((f) => f.origin === before.origin);
  await import('./lib/status.mjs').then((m) => m.writeState(session, signedOut ? 'signed out' : 'not shared here')).catch(() => {});
  if (!before.on) return null;
  keepTabServer(session, { ...before, on: false });
  return signedOut
    ? 'the tray is signed out, so recon is off. Sign in to the tray to turn it back on.'
    : `${TOOLS[harness] ?? harness}'s work here is no longer shared, so recon is off in this tab.`;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

async function main() {
  const payload = await readStdin().catch(() => ({}));
  const event = payload.hook_event_name || 'SessionStart';

  // MINT'S POLICY: arm on ANY recognized harness — the client token authenticates the recon
  // hooks wherever they run (local claude-code, codex, a container). Unknown → silent no-op
  // (never guess). Detection is shared (detectHarness — payload-first, because
  // codex inherits the parent env).
  const { harness } = detectHarness(process.env, payload);
  if (!harness) return;

  const current = currentServer();
  const connected = current?.several ? await sayWhichServer(current, payload, harness) : null;
  const changed = event === 'UserPromptSubmit' ? await sayWhatChanged(payload, harness, current) : null;
  if (connected ?? changed) return void process.stdout.write(JSON.stringify({ systemMessage: `Pathsayer: ${connected ?? changed}` }));
  if (current?.several || changed !== null) return;

  // the shared auth module owns paths, freshness, and locking. The rig's and the
  // containers' PATHSAYER_TOKEN_FILE / PATHSAYER_TICKET_FILE pins are honored inside it.
  const origin = resolveOrigin(); // the server an install named, or none (2026-11-27: no built-in one)
  const sessionId = payload.session_id || 'default';
  // ONCE PER MACHINE, BY ANY RUNG (2026-09-15): the tray's client-token file, PATHSAYER_TOKEN,
  // or the cached bearer — any of them is silence, whatever session this is. Only a machine with
  // none (no tray signed in, no variable, no cached bearer) hears anything.
  if (origin && hasBearer({ origin })) return;
  if (process.env.PATHSAYER_TOKEN) return; // a pasted token arms the machine, whatever its server
  // 2026-11-27 — a tray signed in to ANY server arms the machine: the hooks follow the tray that ships
  // the session (lib/shipper.mjs), so a machine whose only tray serves another server is not unarmed.
  if (trayFiles().length > 0) return;

  // ONE plain line to the USER (`systemMessage` is the hook field the harness shows the person,
  // never the model) — install and sign in to the tray, or create a token and set the variable.
  // Nothing goes to the model: since the plugin's MCP entry became the local proxy (2026-09-15)
  // the `mint_client_token` op has no principal to mint for through it, so the directive that used
  // to follow this line (call the op with a staged ticket; the hooks redeem it) is retired here —
  // no ticket is staged, no model call is asked for. The op and the redeem route stay on the
  // server for plugins that have not updated, until the fleet has moved.
  void event; void sessionId; void randomBytes; void stageTicket;
  const userLine =
    'Pathsayer: this machine\'s recon hooks are not armed. Install and sign in to the Pathsayer tray, ' +
    'or set PATHSAYER_TOKEN from "Connect Cloud Device" in the Pathsayer web app.';
  process.stdout.write(JSON.stringify({ systemMessage: userLine }));
}

// Ends by returning, never process.exit — Node 24 on Windows aborts at exit after a fetch
// (2026-09-10, Casey; the why is on recon-hook.mjs's tail, the pin is windows-exit.test.mjs).
main()
  .then(() => { process.exitCode = 0; })
  .catch(() => { process.exitCode = 0; }); // fail-open: a mint-hook error must never block the turn
