// Puts idle agents to sleep and resumes them, for main.js and by hand:
//
//   node sleep.mjs sleep [--dry] [--hours H] [--max N] t8 t14
//   node sleep.mjs resume [--dry] t8
//
// Prints { done: [address], kept: { address: why } }. To sleep, an agent's program is stopped and
// rest.sh waits in its shell. The conversation is in the terminal's label before the program
// stops, and leaves it only once the resumed agent has been seen running.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LABEL, PROGRAMS, UUID, carried, inputEmpty, processes, quote, savedSleep, stillRunning } from "./programs.mjs";

const HOME = homedir();
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");
const CODEX = process.env.CODEX_HOME || join(HOME, ".codex");
const AGY = join(HOME, ".gemini", "antigravity-cli");
const REST = join(dirname(fileURLToPath(import.meta.url)), "rest.sh");
const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish"];
const STOP_MS = 20000, START_MS = 30000;
// A resume that fails ends at once: only an agent still there after this is awake.
const SETTLED_MS = Number(process.env.AGENT_SLEEP_SETTLED_MS ?? 5000);

// Why an agent is left as it is.
class Kept extends Error {}

const run = (command, args, env = process.env) => execFileSync(command, args,
  { encoding: "utf8", timeout: 20000, maxBuffer: 64 * 1024 * 1024, env, stdio: ["ignore", "pipe", "pipe"] });
// Run from a terminal, hc would sign what it types with that terminal.
const HC_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HC_(?:SCOPE|TERMINAL_)/.test(k)));
const hc = (...args) => run("hc", args, HC_ENV);
const get = (t) => JSON.parse(hc("get", t, "--json"));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(ms, test) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(300)) if (test()) return true;
  return false;
}

async function rows(file, sql, value) {
  if (!existsSync(file)) return [];
  let Database;
  process.removeAllListeners("warning"); // node:sqlite says it is experimental
  try { Database = (await import("node:sqlite")).DatabaseSync; } catch { /* Node before 22.5 */ }
  if (!Database) {
    return JSON.parse(run("sqlite3", ["-readonly", "-json", file, sql.replace("?", `'${value.replaceAll("'", "''")}'`)]).trim() || "[]");
  }
  const db = new Database(file, { readOnly: true });
  try { return db.prepare(sql).all(value); } finally { db.close(); }
}

function openFiles(pid) {
  if (process.platform !== "linux") return run("lsof", ["-p", String(pid), "-Fn"]);
  return readdirSync(`/proc/${pid}/fd`).map((fd) => {
    try { return readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { return ""; }
  }).join("\n");
}

const idsIn = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))];
const only = (list) => {
  if (list.length !== 1) throw new Kept("its conversation can't be identified");
  return list[0];
};

// Each finds the conversation a running program is in: { id, name, cwd }.
const FIND = {
  "claude-code"(t, pid) {
    const s = JSON.parse(readFileSync(join(CLAUDE, "sessions", `${pid}.json`), "utf8"));
    const file = join(CLAUDE, "projects", String(s.cwd).replace(/[^A-Za-z0-9]/g, "-"), `${s.sessionId}.jsonl`);
    only(s.pid === pid && existsSync(file) ? [file] : []);
    if (readFileSync(file, "utf8").includes('"name":"CronCreate"')) throw new Kept("it has a scheduled task");
    return { id: s.sessionId, name: s.name, cwd: s.cwd };
  },

  // Codex holds its conversation's log open. Under its shared daemon it doesn't: then the
  // terminal's title and folder have to name one conversation, and only one.
  async codex(t, pid) {
    const cwd = t.foreground.cwd;
    const title = (t.title ?? "").replace(/ \| [^|]*$/, "").replace(/^[^\p{L}\p{N}_(\[«"']+/u, "").trim();
    const open = idsIn(openFiles(pid), /\/rollout-[^/\n]*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl/g);
    const found = await rows(join(CODEX, "state_5.sqlite"),
      "select id, name, rollout_path from threads where cwd = ? and archived = 0 and source not like '{%'", cwd);
    const one = only(found.filter((r) => (open.length ? open.includes(r.id) : title && r.name === title)));
    only(existsSync(one.rollout_path) ? [one] : []);
    return { id: one.id, name: one.name || title, cwd };
  },

  async antigravity(t, pid) {
    const open = idsIn(openFiles(pid), /\/antigravity-cli\/brain\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/g);
    const known = (await Promise.all(open.map((id) => rows(join(AGY, "conversation_summaries.db"),
      "select conversation_id, title, parent_conversation_id, not_fully_idle from conversation_summaries where conversation_id = ?", id)))).flat();
    if (known.some((k) => k.not_fully_idle)) throw new Kept("it works in the background");
    // Its sub-agents' conversations are open too: theirs have a parent.
    const root = only(known.length === open.length ? known.filter((k) => !k.parent_conversation_id) : []);
    only(existsSync(join(AGY, "conversations", `${root.conversation_id}.db`)) ? [root] : []);
    return { id: root.conversation_id, name: root.title, cwd: t.foreground.cwd };
  },
};

const isFolder = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const bareShell = (t) => t.foreground?.pid === t.pid && SHELLS.includes(basename(t.argv[0]).replace(/^-/, ""));
const resting = (t) => Boolean(t.foreground?.argv?.some((a) => basename(a) === "rest.sh"));
function typeRest(address, mode, s) {
  hc("keys", address, "ctrl+c"); // a half-typed command would run with this one as its arguments
  hc("send", address, ` ${["sh", REST, mode, s.name, s.cwd, ...s.argv].map(quote).join(" ")}`);
}

async function sleep(address, { hours, dry }) {
  const t = get(address);
  const app = t.status?.app, program = PROGRAMS[app];
  if (t.state !== "live" || !program) throw new Kept("not an agent that can sleep");
  if (!["idle", "done"].includes(t.status.state)) throw new Kept("it is working or needs you");
  if (Date.now() - t.status_ms < hours * 3600000) throw new Kept("not idle for long enough");
  const pid = t.foreground.pid;
  if (pid === t.pid || !SHELLS.includes(basename(t.argv[0]).replace(/^-/, ""))) throw new Kept("no shell behind it to come back to");
  const options = carried(program, t.foreground.argv);
  if (!options) throw new Kept("its options can't be carried over");
  const { id, name, cwd } = await FIND[app](t, pid);
  if (!UUID.test(id)) throw new Kept("its conversation can't be identified");
  const argv = [t.foreground.argv[0], ...program.start(id, options)];
  if (!isFolder(cwd)) throw new Kept("its folder is gone");
  if ([REST, cwd, ...argv].some((a) => /[\\\x00-\x1f\x7f]/.test(a))) throw new Kept("a path or option can't be typed safely");
  const saved = { app, id, cwd, argv, since: t.status_ms, name: (name || program.name).replace(/[\\\x00-\x1f\x7f]/g, " ").slice(0, 120) };

  // Last, as close to the stop as can be: what the person or the agent may have changed since.
  if (stillRunning(processes(run("ps", ["-Ao", "pid=,ppid=,command="])), pid)) throw new Kept("something it started is still running");
  if (!inputEmpty(hc("read", address), program)) throw new Kept("its input may hold text");
  const now = get(address);
  if (now.status_ms !== t.status_ms || now.foreground?.pid !== pid) throw new Kept("it just changed");
  if (dry) return;

  hc("label", address, `${LABEL}=${JSON.stringify(saved)}`);
  process.kill(pid, "SIGTERM");
  if (!await until(STOP_MS, () => bareShell(get(address)))) throw new Kept("it was asked to stop and hasn't yet");
  typeRest(address, "wait", saved);
  if (!await until(STOP_MS, () => resting(get(address)))) throw new Kept("it stopped, but its tab isn't waiting: use Resume");
}

async function resume(address, { dry }) {
  const t = get(address), saved = savedSleep(t.labels);
  if (!saved) throw new Kept("not asleep");
  const awake = () => get(address).status?.app === saved.app;
  if (!awake()) {
    const waits = resting(t);
    if (!waits && !bareShell(t)) throw new Kept("another program is running in its terminal");
    if (!isFolder(saved.cwd)) throw new Kept("its folder is gone");
    if (dry) return;
    // After a restart, or a resume that failed, only the shell is left.
    if (waits) hc("keys", address, "enter");
    else typeRest(address, "now", saved);
    if (!await until(START_MS, awake)) throw new Kept("it didn't start");
    await pause(SETTLED_MS);
    if (!awake()) throw new Kept("it ended right after it started");
  }
  if (!dry) hc("label", address, `${LABEL}=`);
}

export async function main([action, ...args]) {
  const options = { hours: 0, max: Infinity, dry: false }, addresses = [];
  while (args.length) {
    const a = args.shift();
    if (a === "--dry") options.dry = true;
    else if (a === "--hours" || a === "--max") options[a.slice(2)] = Number(args.shift());
    else addresses.push(a);
  }
  const act = { sleep, resume }[action];
  if (!act || !addresses.length || Number.isNaN(options.hours + options.max)) throw new Error("Usage: sleep.mjs sleep|resume [--dry] [--hours H] [--max N] <terminal>...");
  const done = [], kept = {};
  for (const address of addresses) {
    if (done.length >= options.max) break;
    try { await act(address, options); done.push(address); }
    catch (e) { kept[address] = e instanceof Kept ? e.message : `couldn't check it (${String(e.message).split("\n")[0].slice(0, 120)})`; }
  }
  return { done, kept };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await main(process.argv.slice(2))));
}
