# ENTROPY: Everything Is Down

Real-time infrastructure crisis game. TypeScript, Bun workspaces, Canvas 2D.

## Layout

- `packages/engine`: deterministic fixed-step simulation (20 Hz), registry of node types, link kinds and mechanics, actions, replays, snapshots.
- `packages/render`: canvas renderer and camera.
- `packages/content`: handcrafted scenarios, scenario builder, cosmetics, help text.
- `packages/procgen`: level generator, calibration, reference bot, campaign manifest, modes (daily, endless, sandbox, challenge codes), packs.
- `packages/client`: browser/PWA/Capacitor client (screens in `src/ui`).
- `packages/protocol`: save format and migrations; network messages.
- `packages/tools`: developer CLIs (`levels.ts`, `tune.ts`, `tune-modes.ts`).

## Commands

- Typecheck: `bunx tsc -p tsconfig.json --noEmit`
- Tests: `bun test`
- Dev server: `bun run dev`; build: `bun run build`
- Level tools: `bun packages/tools/src/levels.ts <generate|preview|validate|bot|export|import|modes> ...`
- Campaign tuning (slow, deterministic, run in the background): `bun packages/tools/src/tune.ts --jobs 4`

## Rules

- The engine is deterministic: no `Math.random`, `Date.now` or wall-clock reads in `packages/engine`; use `Rng`.
- Level ids are stable (`main:0042`); never renumber. Bump `GEN_VERSION` when generated content changes and re-run the tuner.
- New mechanics must respect introduction order (`packages/procgen/src/chapters.ts`); a level may only use mechanics introduced at or before it.
- Player-facing text and docs: plain and specific. Say what something does and what to do about it. No hype, filler, rhetorical questions or em-dash flourishes.
- Never state that a feature, test, build or result exists unless it was produced or run.
- Do not put model names or version identifiers in code, comments, docs or commit messages (agent definitions use the family aliases they need).

## Delegation policy

The lead session plans, makes architectural calls, does the hard debugging and integrates. It delegates narrow, well-specified work to the project agents in `.claude/agents/`, always passing the model and effort explicitly:

| Agent | Model | Effort | Use for |
|---|---|---|---|
| `implementer` | sonnet | medium | Routine implementation, UI, rendering, multiplayer features, procedural content, scenario authoring, tests, moderate debugging |
| `explorer` | haiku | low | Finding code, listing identifiers, summarising logs and script output (read-only) |
| `scribe` | haiku | low | Docs and simple pattern-following edits |
| `verifier` | haiku | low | Running checks and reporting failures (no edits) |
| `specialist` | opus | high | Escalation only: a cheaper attempt failed, or the problem needs deep reasoning (determinism, desync, balance) |

Working agreements:

- At most three agents at once. Run them in parallel only when their files do not overlap; otherwise use `isolation: "worktree"` and merge afterwards, or run them one after another.
- Commit before launching worktree agents: a worktree starts from the last commit.
- A task handoff states the goal, the files in scope, the interfaces to use, the acceptance checks and the commands to run. Keep it short; point at files instead of pasting them.
- Repetitive computation (campaign validation, tuning, sweeps) runs as scripts, not as agent work. Agents read the script's summary, not its full output.
- Escalate one step (haiku → sonnet → opus) only after an actual failure or a concrete reason, and record the reason in the task.
- The lead re-runs typecheck and tests after every merge and owns the final verification.
- To confirm which model an agent ran on, check the `model` field of its transcript under `~/.claude/projects/<project>/<session>/subagents/`.
