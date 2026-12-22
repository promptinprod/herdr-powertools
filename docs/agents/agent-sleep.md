# `agent-sleep`

Notes for agents on the mod in `packages/agent-sleep/mods/agent-sleep/`. The index and what holds for every mod are in `AGENTS.md`. Not a clone. Proposed in issue #128.

It stops agents that have been idle for long, keeps their tabs, and resumes the same conversation when the tab is shown again.

## What is where

- `main.js`: headless, in a hidden 0 px block (`agent-sleep`). Every 5 minutes it offers sleep.mjs the agents that may sleep as far as Herdr shows (`sweep()`). Every half second it looks for a sleeping terminal on the tab shown (`tick()`), and for a request or a key command.
- `sleep.mjs`: run with `node`, for one or more addresses: `sleep [--dry] [--hours H] [--max N]` or `resume [--dry]`. It makes every check that needs the process, the screen or the agent's files, then acts. Prints `{ done, kept: { address: why } }`.
- `programs.mjs`: what is known of each agent, and the rules on text alone, so `programs.test.mjs` runs them as they are.
- `rest.sh`: what a sleeping terminal runs, in its own shell. After Enter it becomes the agent (`exec`), so Herdr sees the agent in the foreground.
- State: the terminal label `powertools.sleep`, JSON `{ app, id, cwd, argv, since, name }`. `tabs-names` draws its moon from it, and `pane-menu` chooses between Sleep and Resume by it. `pane-menu` asks through shared `agent-sleep.request`, `{ action, address }`, which the next tick takes. The switch and the delay are `agent_sleep` and `agent_sleep_hours` in shared `powertools.features`.

## Behavior to preserve

- **Off unless `agent_sleep` is true**, unlike the other features: it stops programs. `wanted()` in `feature-blocks.js` and `features()` in the settings have the same exception.
- **In doubt, leave the agent running.** A check that throws is a doubt (`main()` in `sleep.mjs`). Don't widen a rule to make more agents sleep without a case that shows it is safe.
- **The label is written before the stop and cleared last.** Clear it only after the agent was seen again and is still there 5 seconds later (`SETTLED_MS`): an agent given a conversation it can't find starts, then ends. `main.js` waits 10 seconds when Enter was pressed by hand.
- **Never type into another program.** `resume()` types only into a bare shell, and presses Enter only while `rest.sh` is in the foreground. `typeRest()` presses Ctrl+C first: without it, a command left half-typed in that shell runs with the resume line as its arguments.
- **An input is empty only when all of it is.** Text can sit under an empty first line, so `inputEmpty()` reads down to the input's border, or to a blank line for a program that draws none.
- **One resume by itself per visit of the tab** (`stay`). An agent put to sleep on the tab shown is in `stay` too, or it would wake at once.
- **A shell child is never a helper,** whatever its command line says: a dev server in a folder called `mcp` runs under one. The one exception is the `sh -c exec 3<&0;` that Claude Code starts MCP servers with.
- `hc` signs what it sends with the terminal it is run from, which a shell can't read: `HC_ENV` drops those variables.
- The last checks (children, input, `status_ms`) come right before the stop. Between them and the stop a key can still arrive.

## Trying it

`node --test packages/agent-sleep/mods/agent-sleep/*.test.mjs`. `sleep.test.mjs` runs the helper against a stand-in `hc`, with a process of its own as the agent (macOS and Linux). To see what would sleep without stopping anything: `node sleep.mjs sleep --dry t1 t2`.

Tried from a shell on macOS (Herdr 0.1.21) with a throwaway Claude Code agent: sleep, resume with its model kept, text in the input (also under an empty first line), Ctrl+C in the sleeping terminal then resume with a half-typed command in the shell, a conversation that doesn't exist (the label stays), another program in the foreground, then a retry. Codex and Antigravity were only tried with `--dry`, on running agents. In the screenshot sandbox, with a stand-in for `claude`: the moon and the sleeping screen, a labelled bare shell (as after a restart) resumed by showing its tab and its label then cleared, **Sleep agent** in the menu, a request refused with its notification, and the settings opened. The tests also pass on Linux (a Debian container). Not tried: real agents on Linux, shells other than zsh, a click on the menu or the switch, a real restart with this version, and the timed sweep on real agents (`main.test.mjs` covers what it picks).

The picture was shot on a Retina display and halved, so it is in the pixels `pictures.json` expects.
