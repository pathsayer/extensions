# Pathsayer extensions

Pathsayer's public distribution — one place for everything we ship for AI coding
agents. This repo is **both**:

- **`plugins/`** — a plugin marketplace for Claude Code and Codex — one artifact,
  both harnesses. Add it, install the plugin, and you get the skills **and** the
  Pathsayer MCP server wired up in one step.
- **`skills/`** — the same skills as raw, portable `SKILL.md` files (the open
  Agent-Skills format), for any tool or for reading directly.

The plugin's hooks run on the Node.js already on your machine. It needs Node.js 22 or newer.

## Claude Code

```
/plugin marketplace add pathsayer/extensions
/plugin install pathsayer@pathsayer
```

This installs the skill (`/pathsayer:recon`) and
connects the Pathsayer MCP server. On first use, run `/mcp` to authenticate.
Turn on auto-update for the `pathsayer` marketplace in `/plugin` so releases
arrive on their own; otherwise `/plugin update pathsayer@pathsayer`. From
1.0.20260908.12 an update takes effect in the running session on its next hook
fire — the hooks run the newest installed version, no restart. From
1.0.20260916.2 the plugin keeps itself current: every hook reply tells it which
build the marketplace serves, and a session behind it updates itself in the
background (Claude Code, the public marketplace only). A release that adds a
hook event, changes the MCP connection or rewrites the skill still loads at the
next session start — the assistant tells you once to run `/reload-plugins`,
naming what it picks up.

From 1.0.20260923.4 the plugin runs a Pathsayer Constellation's work: a session
started for a task the group posted saves its work at every stop, ships it, and
asks Pathsayer for the next task before it ends — so the Stop hook's budget is
590 seconds and the first prompt's is 60. Outside such a session both hooks
return at once; an ordinary session feels nothing. A Claude Code Cloud
environment that reuses a warm container runs the plugin that container booted
with, and the plugin's self-update (above) is what brings a reused container
forward.

(Installed before 2026-09-08 from `https://pathsayer.com/plugin/marketplace.json`?
That channel is retired: `/plugin marketplace remove pathsayer`, then the two
lines above. Then verify from a shell, not the in-app UI:
`claude plugin list` must show `pathsayer@pathsayer` enabled — an in-app
`/plugin install` has been seen to report success and persist nothing, leaving
every cached version orphaned and no hook firing; `claude plugin install
pathsayer@pathsayer` from the shell fixes it.)

### Claude Code Cloud (claude.ai/code)

Cloud sessions run on a fresh VM, so the plugin is installed by the
environment, once, in its settings:

1. Network access → **Custom**, check **Also include default list of common package
   managers**, and add `pathsayer.com` to Allowed domains. (Nothing for GitHub: that
   traffic rides the GitHub proxy and never passes the allowlist.)
2. Setup script:
   ```
   claude plugin marketplace add pathsayer/extensions
   claude plugin install pathsayer@pathsayer
   claude plugin update pathsayer@pathsayer
   ```
   It runs before Claude Code starts, so the plugin is live at boot — once: the
   environment's filesystem is snapshotted after the script's first run and every
   later session starts from that snapshot, so the build the snapshot holds is
   the build every session's FIRST prompt runs on. From 1.0.20260916.2 the plugin
   updates itself from inside a session, but that update lands in the session's
   own clone of the snapshot, never in the snapshot — the next session's first
   prompt is on the old build again. The snapshot is rebuilt, and the script
   re-run, when the environment's setup script, allowed network hosts, or
   environment variables CHANGE (a change of bytes — saving the same text does
   nothing), and on its own after roughly seven days. To move an environment to
   a newer build now, change any of those (a comment line, a variable) once.

Every session in that environment then installs and arms itself; the recon hooks
serve there like anywhere else, and once the environment holds a token (see
**Tokens** below) its transcripts are captured as the session runs.

## Codex

The same repo, the same plugin. Codex 0.126 or newer.

```
codex plugin marketplace add pathsayer/extensions
codex plugin add pathsayer@pathsayer
```

Two steps Codex adds that Claude Code does not:

1. **Trust the hooks once.** Codex runs a plugin's hooks only after you review
   them: `/hooks` in Codex lists the Pathsayer set — trust it. Codex records
   trust against each hook's definition, so a plugin update re-asks only when a
   hook itself changes, not on every version. (1.0.20260923.4 changes two hook
   definitions — the Stop and first-prompt budgets, for Constellation work — so
   that update asks once more.)
2. **Approve the mint on first use.** The first prompt directs the model to call
   `mint_client_token` on the Pathsayer MCP server; Codex asks you to approve
   that call once. After it, the recon hooks are armed for the machine.

Then hooks and skills run as in Claude Code — recon on prompts and edits, the
deep recon on a commit after every `git commit`. The session is captured locally by the Pathsayer
tray. (The status line is Claude Code's; Codex has no plugin-drivable one, and
the plugin installs nothing there.)

### Codex Cloud (chatgpt.com/codex)

Cloud tasks run in an environment you configure once, per repository. On Home, beside Devices,
**Connect Cloud Device** → **Codex** shows the four settings with your token already in them:

1. **Create environment.** Create a [new Codex Cloud
   environment](https://chatgpt.com/codex/cloud/settings/environment/create), choose the GitHub
   repository, and name it.
2. **Secrets.** Click **Add +** and add a secret named `PATHSAYER_TOKEN` whose value is the token the
   modal shows. Secrets reach the setup script only and are removed before the agent runs.
3. **Setup script.** Switch it to **Manual** and paste the one line:
   ```sh
   curl -fsSL https://pathsayer.com/install/codex-cloud | sh
   ```
   The hosted script (readable at that URL) installs the plugin, trusts its hooks, writes the token to
   the file the plugin reads, and approves the Pathsayer MCP tools for the environment. Leave Container
   Caching on and the maintenance script empty: a cached container keeps what setup wrote, and a
   rebuilt one runs setup again.
4. **Agent internet access.** Set it to **On** and add `pathsayer.com` to the allowed domains.

**Create** then adds the environment as a cloud device on Home, named **Codex Cloud**. Its sessions
are their own harness — a repo shared from that card is the stream **Codex Cloud · owner/repo** — and
every task there arrives signed in; the plugin updates itself through Codex's own verbs. A shared
Team or Enterprise environment shows its settings to every member, so the token in its secret is as
visible as the rest of the environment: personal environments are the instruction. To sign the
environment out, revoke the token from its card; the same icon then creates a new one, and you replace
the secret's value with it.

### The Pathsayer status line

The plugin also wires the Pathsayer status line into your profile (a SessionStart
hook writes `statusLine` into your `settings.json` on first run — Claude Code has
no manifest field for status lines, so this is the documented plugin pattern). It
shows the last recon serve riding along under your session, and wraps your
existing usage bar (`ccusage`, when installed) above it. It appears at your
next interaction after the hook runs — settings hot-reload, no restart needed.

- **Your own status line is never touched**: if `settings.json` already has one
  that isn't ours, the hook does nothing, ever.
- **Opt out**: delete the `statusLine` block from your `settings.json` (or set
  your own via `/statusline`). That sticks — the hook records the install in
  `<config-dir>/pathsayer/statusline-installed.json` and never re-adds a status
  line you removed.
- **Opt back in**: delete that marker file and start a session, or point
  `/statusline` at the plugin's `scripts/statusline.sh` yourself.

## Raw skill (any tool)

```
curl --create-dirs -o ~/.claude/skills/recon/SKILL.md \
  https://raw.githubusercontent.com/pathsayer/extensions/main/skills/recon/SKILL.md
```

## Tokens

The plugin's hooks and MCP tools sign in through the **Pathsayer tray** on your machine: sign in
once and the tray writes a client token they read. Nothing else to do on a laptop.

**Claude Code Cloud** — on Home, beside Devices, **Connect Cloud Device** walks the three
cloud-environment settings, once, with nothing in any repo (in the prompt box's environment
dropdown, at claude.ai/code or in the Claude app, select "Add cloud environment..." or modify an
existing environment from its settings gear in the Cloud submenu): network access set to Custom, the
default package-manager list kept, `pathsayer.com` in Allowed domains, and ONE line in Setup script,
which the modal shows with your token already in it:

```sh
curl -fsSL https://pathsayer.com/install/claude-code-cloud | PATHSAYER_TOKEN=<token> sh
```

The hosted script (readable at that URL) installs and updates the plugin and writes the token to the
file the plugin reads first, `~/.config/pathsayer/client-token-pathsayer.com.json`, mode 0600 — so
every session there arrives signed in. **Do not put the token in Environment variables**: the dialog's
own caption says values there are visible to anyone using the environment, and they are copied into
every process a session starts, including tools that have nothing to do with Pathsayer (measured
2026-09-16: six processes held it). The token on that one line lives in the setup script's own
process for milliseconds and never in the session's. If you set `PATHSAYER_TOKEN` as a variable
earlier, delete it — the file wins anyway, but the variable is what leaks. On a **shared** Team or
Enterprise environment every member can open the environment read-only and read the setup script,
so the token in it is visible to your whole organization exactly as a variable would be; personal
environments are the instruction. If your plan offers **API credentials** in that dialog (Pro and
Max, per Anthropic's docs), prefer that — the key stays outside the session entirely. The file is the
plugin's, not for reading: a session that prints it puts the token in its own local transcript. What
LEAVES the environment is masked — the plugin replaces its own token, byte for byte, in every
transcript chunk it ships and every recon fire or MCP call it posts, so the record never holds it; that
covers the Pathsayer token only, never your other keys. **Create**
then adds the environment as a cloud device on Home, named **Claude Code Cloud** (rename it from its card). Its
sessions are their own harness: a repo shared from that card is the stream **Claude Code Cloud ·
owner/repo**, beside the laptop's **Claude Code · owner/repo**, placed wherever you choose — sharing
is per harness × repo, per device, explicit, as on a laptop. Every new session there arrives signed in, and the
device's card shows when a session there last reached Pathsayer ("never connected" means the
network setting or the setup script is wrong). A token never expires; the one way to sign a cloud
device out is the revoke icon beside its name on its card (it asks first). The device stays, reading
"unlinked", with what it shared still in its spaces; the same icon then creates a new token for it.
Signing out of the tray on a laptop does not touch it.

## What's here

- **`recon`** — recall the reasoning and decisions behind existing work before
  building or editing it, and deep recon: the same recipe over a commit, run for
  you after every `git commit`.

---

*This tree is generated from the Pathsayer monorepo (`core/extensions`) — do not
edit it here; edit the source and let the publish pipeline rebuild it.*
