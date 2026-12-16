---
name: groundworks-nudge
description: >
  Work through browser Nudge prompts with their selected element, route, styles,
  screenshots, and amendments. Use for /groundworks-nudge, Nudge, Pins, "what
  is marked", or a numbered browser mark. Runtime-neutral: every agent
  uses the same local CLI and store; native hooks are optional conveniences.
trigger: /groundworks-nudge
argument-hint: "[short session label]"
---

# /groundworks-nudge

A Nudge is a browser prompt with captured UI context. Treat its prompt as if it
had been written in the conversation. The Chrome extension and temporary Safari
developer preview share one local bridge, store and agent roster across runtimes.
`groundworks-nudge` is the only agent entry point; do not hardcode a runtime
home or read a copied store path.

## Boundary

Invoking the Skill opts this session into Nudge. Never arm a watcher without the
user invoking this Skill or explicitly requesting the Nudge channel for this
session. An explicit `groundworks-sandbox` invocation includes that request:
arm for the sandbox title and its worktree. Installation still follows the
guided setup's consent. A Nudge does not broaden authority beyond its prompt.

## Arm the session

First run `groundworks-nudge status --check`. Follow `source.localGuide` from its
versioned readiness report, or the public [Guided setup for agents](https://github.com/gstangl/nudge-extension/blob/main/INSTALL.md#guided-setup-for-agents)
when the command or that report is unavailable. Do not interpret an older
CLI's identity response as the new readiness report.
An explicit request to use Nudge authorizes this session's connection, but a
missing component follows that guide's installation consent. Reuse existing
setup permission; do not ask again for an already authorized installation.
The guide also applies when this Skill is not yet installed. Groundworks may
offer a link to it; Nudge remains usable without adopting Groundworks.

Choose the toolbar label before starting the watcher:

- A short name supplied with the invocation is used verbatim.
- Without a name, derive a two-to-four-word label from the conversation topic.
- A number, Nudge reference, or work instruction is not a label.
- When this session owns one direct localhost port, append `:<port>` to the label.
  With Portless, use the worktree/app name; the shared proxy port is not a
  session identity.

For an agent launched with Nudge's [ACP launcher](https://github.com/gstangl/nudge-extension/blob/main/INSTALL.md#opt-in-acp-launcher),
use `groundworks-nudge acp-arm --label "<label>" --project "$PWD"` in the
experiment worktree. This command checks or starts the bridge and binds only the
active ACP session. Keep its returned agent ID. The launcher owns the watcher and
wakes the same thread, so skip the direct watcher instructions and verify routing
below. When resuming into a new launcher, arm again before accepting new feedback.

Run the watcher as a managed long-running child process:

```sh
groundworks-nudge watch --label "<label>" --project "$PWD" --wake <push|pull>
```

Use `push` only when this runtime can surface watcher output as a new agent turn.
Use `pull` otherwise. Missing or invalid capability is always `pull`. In a Codex
session leave `--wake` out: the command checks the session's own queue itself.
Start the watcher attached to the session, never with `&`, `nohup` or `disown`:
it ends itself as soon as the session no longer holds it.

What decides this is the tool that starts the watcher, never the editor around it
(Zed, T3 Code, Cursor, and similar GUIs are the editor, not the runtime).
Zed is a tested surface: Claude Code in Zed uses Monitor, so arm with `--wake push`.

- **Claude Code** — start it with the persistent `Monitor` tool and pass
  `--wake push`. Monitor's stdout re-enters the conversation, and that is the
  autonomous wake. A background shell is not a push channel: its output goes to a
  file no turn reads, so a watcher armed that way is `--wake pull`.
- **Codex** — start it as a long-running command without `--wake`. It reports
  `wake: push` when this Codex can queue a message into its own session
  (`codex queue`); an order then starts a turn in this conversation by itself, or
  follows the running one. Do not poll the command. `wake: pull` means this Codex
  has no such queue.
- **Grok Build and other local agents** — start it as a long-running child
  process and pass `--wake pull`, unless that runtime has its own channel that
  turns watcher output into a new turn.

If the host tool expires while the opted-in session stays open, restart the
watcher with the same label, route scope and wake capability. Do not start a
second copy while its previous watcher still runs. Read the queue under the
same ownership rules.

Keep the `agentId` printed by the command for later scoped reads. The command
normalizes Claude Code, Codex, and generic agent identities before joining the
same roster.

## Preview binding and connection proof

Run `groundworks-nudge previews --project "$PWD"` in the worktree being edited.
`--project` is the worktree that serves the preview, not where the session
started: for a Groundworks task, pass the task's worktree from
`groundworks change status --task <id>`, also to `watch`.
Portless discovery verifies the serving process's directory against this Git
worktree, including app subdirectories. The project-scoped watcher refreshes
these host claims on each heartbeat, so previews started after arming are bound
automatically. Sibling worktrees are excluded. Never guess ownership from a
hostname prefix, branch label or port alone.

For a direct localhost app, or a preview not discoverable through Portless,
pass its verified browser URL with `watch --url <preview-url>` instead of
`--project`. An empty discovery result means no verified preview yet; it is
not permission to claim other tabs. Restart the watcher with the explicit URL
if the preview uses a different state directory or is not discoverable.

Portless has two ports: each dev server's internal port and the browser proxy
port. Different worktree hostnames can share the proxy port. Use the full
browser URL for scope; do not use an internal server port with `context --port`.
After arming, compare `status` routes with the verified preview: the route's
owner must be this `agentId`, with `via: worktree` or an explicit selection.
Verify the toolbar is visible and connected on that exact page. A live bridge,
armed watcher or hidden toolbar does not prove usable browser interaction.
If browser tools are available, refresh the intended tab and test the actual
connection yourself. Preserve drafts and avoid submitting invented work to an
existing agent. A readiness report alone is not a delivery test.

After arming, run `groundworks-nudge status`. Report connection state only when
the bridge or watcher is unhealthy. If the bridge is down, run
`groundworks-nudge ensure-bridge`; it verifies the listener before starting or
reusing the shared bridge. Chrome's native host can also restore it, but Safari
must not depend on Chrome being open. Never stop an unknown listener.

## Read context

Use the CLI in every runtime:

```sh
groundworks-nudge context --agent-id <agentId> [--url <preview-url>]
groundworks-nudge show <#pill-or-nudge_id>
groundworks-nudge selection
```

The bridge-reported store path is authoritative. `context` returns the current
selection and the open queue. `show` resolves an open pill number before an old
storage id and returns full target, amendment, inbox, and screenshot context.
The selection is current for 15 minutes. After that, say it is stale.

## Queue

Opening the channel is not an assignment. Arming a watcher connects a session;
it does not hand that session the Nudges that were already open. On a fresh
arming, never start work on a pre-existing prompt on your own reading of the
invocation text. Name what is in the queue in one line — how many open prompts,
and who owns them — and ask which to take. Only a prompt the user names, or one
that arrives after arming, is yours to process without asking.

Then process one prompt at a time.

1. Explicitly named Nudges go first, in the order named.
2. Otherwise process open prompts oldest-first.
3. A prompt without text and without an intent is a reference anchor. Do not
   process or resolve it until the user gives that numbered mark an
   instruction. A prompt with an intent is a work order even without text.
4. A new Nudge never interrupts work already in flight. Finish the current
   bounded task, then pull it.
5. An amendment belongs to the same work order. Re-read it before resolving.
6. With URL scope, never edit or resolve a Nudge from another hostname and
   port. Port-only scope is suitable only for direct localhost apps.
7. A Nudge owned by another live agent stays with that agent. Take it over only
   when the user reassigns it, and say so when you do.

If a Nudge is withdrawn, stop immediately. Do not commit or resolve it. Revert
partial work that has no independent reason to remain, then report that it was
stopped.

## Units and intents

A page may declare its things as **units** (`data-nudge-unit`, with an id and
a label) and render its own choice among them with a send button
(`data-nudge-send="<intent>"`). Nudge carries that choice: the Nudge holds
`units` (kind, id, label), the `intent` (id, label), the text from the page's
field and the page's `context` — the units it said it was showing when the
Nudge was sent, which also travels with ordinary element Nudges. Nudge assigns no meaning to a
kind or an intent. The project that declares them defines what they mean: look
for its rule (its agent instructions or the skill that owns that page, e.g. a
sandbox playbook) before acting. Without such a rule, treat the intent label as
the instruction, the units as its subject, and the text as the details.

A Nudge with several units is one work order about all of them together. Never
split it into one task per unit.

## Work and resolve

Read the target and screenshot, locate the source, apply the smallest authorized
change, and verify the rendered result. Never put Nudge ids or provenance into
source comments. A commit may use the durable id, such as `[nudge_1046]`; never
use the wrapped pill number.

Resolve only after the change is verified:

```sh
groundworks-nudge resolve <nudge_id>
```

The command distinguishes `not_required`, `captured`, and `pending` after-image
evidence. Never claim visual evidence when it says `pending`. A successful item
needs only one short completion line: `nudge_X ✓ <result>`.

## Failure behavior

- Bridge unavailable: preserve the prompt in the store and report the broken
  link; do not invent context.
- Agent identity missing: the watcher refuses to arm; use the CLI-generated id
  or a supported runtime adapter.
- Ambiguous reference: show the matching open queue and ask which Nudge.
- Resolve fails or the Nudge was withdrawn: do not report completion.
