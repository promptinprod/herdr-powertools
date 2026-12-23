// What sleep.mjs knows about each agent, with no Herdr and no process of its own, so the tests run
// it as it is. Every rule here answers "leave it running" when it can't tell.

import { basename } from "node:path";

export const LABEL = "powertools.sleep";
export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// command: the program's name. mark: how its input line starts. hint: what an empty input shows.
// flags and values: the options a resumed conversation is started with again, without and with a
// value. resume: the options (and Codex's subcommand) that chose the old conversation, dropped.
export const PROGRAMS = {
  "claude-code": {
    name: "Claude Code", command: "claude", mark: "❯", hint: "",
    flags: ["--dangerously-skip-permissions", "--verbose", "--ide", "--chrome"],
    values: ["--model", "--permission-mode", "--effort", "--settings"],
    resume: ["--resume", "-r", "--continue", "-c"],
    start: (id, options) => [...options, "--resume", id],
  },
  codex: {
    name: "Codex", command: "codex", mark: "›", hint: "Ask Codex to do anything",
    flags: ["--no-daemon", "--full-auto", "--search", "--oss", "--dangerously-bypass-approvals-and-sandbox"],
    values: ["--model", "-m", "--profile", "-p", "--sandbox", "-s", "--ask-for-approval", "-a", "--config", "-c"],
    resume: ["resume"],
    start: (id, options) => [...options, "resume", id],
  },
  antigravity: {
    name: "Antigravity", command: "agy", mark: ">", hint: "Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
    flags: [], values: [], resume: ["--conversation"],
    start: (id, options) => [...options, "--conversation", id],
  },
};

// The options to start the program with again, or null when one of its arguments isn't known here:
// dropping it would resume the conversation under other settings.
export function carried(program, argv) {
  if (basename(argv[0] ?? "") !== program.command) return null;
  const kept = [];
  for (let i = 1; i < argv.length; i++) {
    const option = argv[i].startsWith("--") ? argv[i].split("=", 1)[0] : argv[i];
    const joined = option !== argv[i];
    if (program.resume.includes(option)) {
      if (!joined && argv[i + 1] && !argv[i + 1].startsWith("-")) i++;
    } else if (program.flags.includes(argv[i])) kept.push(argv[i]);
    else if (program.values.includes(option) && joined) kept.push(argv[i]);
    else if (program.values.includes(option) && i + 1 < argv.length) kept.push(argv[i], argv[++i]);
    else return null;
  }
  return kept;
}

// Set by Herdr, the system or each shell for itself: they differ and choose no service or account.
const OWN = /^(?:HC_\w+|TERM\w*|COLORTERM|OSC7577_TOKEN|LANG|TMPDIR|SSH_AUTH_SOCK|XPC_SERVICE_NAME|__CF_USER_TEXT_ENCODING|PATH|FPATH|INFOPATH|PWD|OLDPWD|SHLVL|_|GPG_TTY|STARSHIP_SESSION_KEY|ATUIN_SESSION|FNM_MULTISHELL_PATH|CODEX_MANAGED_\w+)$/;

// The name of a variable the program has and a new shell doesn't, or the other way round, or null.
// `text`: the variables as `ps` prints them, NAME=value with spaces between. `fresh`: { name: value }.
export function ownVariable(text, fresh) {
  let left = ` ${text.trim()} `;
  for (const [name, value] of Object.entries(fresh)) {
    if (OWN.test(name)) continue;
    const without = left.replace(` ${name}=${value} `, " ");
    if (without === left) return name;
    left = without;
  }
  return [...left.matchAll(/ ([A-Za-z_]\w*)=/g)].map((m) => m[1]).find((name) => !OWN.test(name)) ?? null;
}

// True only when the input line is on the screen and holds nothing, or the program's own hint.
export function inputEmpty(screen, { mark, hint }) {
  const lines = screen.split("\n"), at = lines.findLastIndex((l) => l.startsWith(mark));
  if (at < 0) return false;
  // Text can start on a later line. The input goes down to its border, or else to a blank line.
  const below = lines.slice(at + 1), border = below.findIndex((l) => /^\s*─{3}/.test(l));
  if (below.slice(0, border < 0 ? 1 : border).some((l) => l.trim())) return false;
  const line = lines[at];
  // Codex can draw a side panel after a bar.
  const text = line.slice(mark.length).replaceAll("\u00a0", " ").replace(/\s{2,}│.*/, "").trim();
  return text === "" || text === hint;
}

// The agents' own helpers, which stop with them and come back with them.
const HELPER = /\bmcp\b|\/codex-code-mode-host |sourcekit-lsp|language-server|\/git -c protocol\.ext\.allow=never /;
// Claude Code keeps the Mac awake for five minutes after each turn.
const AWAKE = /^caffeinate -i -t \d+$/;
const MCP_SHELL = /^\/bin\/sh -c exec 3<&0;/;
const SHELL = /^(?:\S*\/)?(?:sh|bash|zsh|dash|ksh|fish)\s/;

// The command of something the agent started that still runs, or null. `list`: [{ pid, parent,
// command }]. A helper is told by the agent's direct child, and what is under it goes with it. A
// shell never is one, whatever its text says: a dev server runs under it.
export function stillRunning(list, pid) {
  const child = list.find((p) => p.parent === pid && !MCP_SHELL.test(p.command) && !AWAKE.test(p.command)
    && (SHELL.test(p.command) || !HELPER.test(p.command)));
  return child?.command ?? null;
}

// `ps -Ao pid=,ppid=,command=`.
export const processes = (text) => text.split("\n").flatMap((line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
  return m ? [{ pid: Number(m[1]), parent: Number(m[2]), command: m[3] }] : [];
});

// One shell word. Backslashes are refused by sleep.mjs: fish reads them inside quotes.
export const quote = (word) => `'${String(word).replaceAll("'", "'\\''")}'`;

// What the label holds, or null for a label this version can't use.
export function savedSleep(labels) {
  try {
    const s = JSON.parse(labels?.[LABEL]);
    return PROGRAMS[s.app] && UUID.test(s.id) && typeof s.cwd === "string" && typeof s.name === "string"
      && Array.isArray(s.argv) && s.argv.length && s.argv.every((a) => typeof a === "string") ? s : null;
  } catch { return null; }
}
