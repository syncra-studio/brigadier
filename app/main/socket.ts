// Holds the daemon socket in a utility process and passes bytes both ways, untouched.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const PROTOCOL_VERSION = 4;
/** macOS caps `sun_path` at 104 bytes including NUL; Linux at 108. Match crates/frames/src/wire/unix.rs. */
const UNIX_PATH_MAX = 103;
const RETRY_MS = 250;
/** A daemon that answered and went is most often restarting: tried this often for SOON_MS, so the new one is joined at once. */
const SOON_RETRY_MS = 20;
const SOON_MS = 2000;
// A daemon that stops answering (paused, hung) keeps its socket open, so nothing closes. Every PROBE_MS a second
// connection waits for the daemon's hello, which its accept thread sends whatever requests are running; none within
// ANSWER_MS drops the link and the usual reconnect takes over. VS Code counts its extension host unresponsive after 3s [D557].
const PROBE_MS = 6000;
const ANSWER_MS = 3000;
/** How often a link nobody answers is checked to still wait at the daemon's socket. */
const RECOVER_MS = 15_000;
const socketPath = process.argv[2];

let port: Electron.MessagePortMain;
let socket: net.Socket | undefined;
let retry: NodeJS.Timeout;
/** The link is connected, its hello written. */
let ready = false;
/** This link had an answer: one a quitting daemon takes and drops has none, and is never retried fast. */
let heard = false;
/** Until when it's tried fast, and when the page and main were last told it's down. */
let soon = 0;
let told = 0;
let lastData = 0;
// A daemon that doesn't answer still holds its lock, and its socket queues the next link; the kernel resets that link only
// when the daemon ends, so it waits there, and no probe adds to a queue nobody takes from. Only a link that ends on its
// own, or never connects, starts a daemon: none beside a paused or hung one, which the page shows offline, as the
// daemon's own start leaves one that doesn't answer be (crates/daemon's replace_older).
let dropped: net.Socket | undefined;
let silent = false;
/** The socket file the link connected to: a daemon started since put another in its place. */
let linked: string | undefined;
let check: net.Socket | undefined;

/** The socket file there now, none once removed. A Windows pipe has no file, and opening it would take the daemon's next
 * link: its name in the pipe list instead, none once its daemon is gone. One replaced there ends the old one, which
 * ends the link itself. */
function file(): string | undefined {
  if (process.platform === "win32") {
    try {
      return fs.readdirSync("\\\\.\\pipe\\").includes(path.basename(socketPath)) ? "pipe" : undefined;
    } catch {
      return "pipe";
    }
  }
  const at = fs.statSync(socketPath, { throwIfNoEntry: false });
  return at && `${at.ino} ${at.ctimeMs}`;
}

function hello(): Buffer {
  const version = Buffer.alloc(4);
  version.writeUInt32BE(PROTOCOL_VERSION);
  return version;
}

/** Past `sun_path`'s cap, the socket is dialled through one short link to its folder in /tmp, as crates/frames' at_path
 * does: made once for this process, again only if something cleared it, and gone when it exits. */
const long = process.platform !== "win32" && Buffer.byteLength(socketPath) > UNIX_PATH_MAX;
let alias: string | undefined;
if (long) {
  process.once("exit", drop);
  // The app ends this process with TERM, which would skip "exit".
  process.once("SIGTERM", () => process.exit());
}

function drop(): void {
  try {
    if (alias) fs.rmSync(alias, { recursive: true, force: true });
  } catch {}
  alias = undefined;
}

function target(): string {
  if (!long) return socketPath;
  if (alias && fs.lstatSync(path.join(alias, "d"), { throwIfNoEntry: false })) return path.join(alias, "d", path.basename(socketPath));
  drop();
  try {
    alias = fs.mkdtempSync("/tmp/brigadier-socket-");
    fs.symlinkSync(path.resolve(path.dirname(socketPath)), path.join(alias, "d"));
    return path.join(alias, "d", path.basename(socketPath));
  } catch {
    drop();
    return socketPath;
  }
}

function dial(): net.Socket {
  return net.connect(target());
}

function connect(): void {
  const current = dial();
  socket = current;
  ready = heard = false;
  // Held until it connects, as is what the page sends meanwhile, which so never goes ahead of it.
  current.write(hello());
  current.on("connect", () => {
    if (socket !== current) return;
    linked = file();
    ready = true;
  });
  current.on("data", (chunk) => {
    if (socket !== current) return;
    silent = false;
    heard = true;
    lastData = Date.now();
    port.postMessage(chunk);
  });
  current.on("error", () => {}); // "close" always follows
  current.on("close", () => {
    if (socket !== current) return;
    const now = Date.now();
    if (heard) soon = now + SOON_MS;
    // A quitting daemon that accepted and dropped without answering is never retried fast.
    else if (ready) soon = 0;
    if (heard || now - told >= RETRY_MS) {
      told = now;
      port.postMessage(null);
      // Main starts a daemon, which stays only if none of this build or newer runs.
      if (current !== dropped) process.parentPort.postMessage("down");
    }
    retry = setTimeout(connect, now < soon ? SOON_RETRY_MS : RETRY_MS);
  });
}

// One port per page load, so a reload starts over with a fresh snapshot.
process.parentPort.on("message", ({ ports: [next] }) => {
  port?.close();
  port = next;
  port.on("message", ({ data }) => socket?.write(data));
  port.start();
  clearTimeout(retry);
  const previous = socket;
  socket = dropped = undefined;
  silent = false;
  lastData = 0;
  // Retry fast while a newly spawned daemon finishes binding its socket.
  soon = Date.now() + SOON_MS;
  previous?.destroy();
  check?.destroy(); // its answer, or none, was the last link's
  connect();
});

// A refused or missing socket ends a probe at once: that daemon is gone or starting, which the link sees for itself.
function probe(): void {
  // Still silent, each page is told again: one that loaded or reloaded meanwhile, its first told it was starting, shows
  // it offline (app/ui's daemon.ts), as it did when each probe dropped the link.
  if (silent) {
    port.postMessage(null);
    // The link waits at the silent daemon's socket. With another there, or none, that daemon was replaced or is gone: the
    // link starts over, and only its being refused starts a daemon. Looking adds no link to a paused daemon's queue.
    if (ready && file() !== linked) {
      dropped = socket;
      socket?.destroy();
    }
    return void setTimeout(probe, RECOVER_MS);
  }
  // Skip opening a probe socket while there is no link to judge, or it is already actively receiving frames.
  if (!port || !socket || socket.destroyed || !ready || Date.now() - lastData < PROBE_MS) {
    return void setTimeout(probe, PROBE_MS);
  }
  const [target, seen] = [socket, lastData];
  const current = dial();
  check = current;
  const asked = Date.now();
  const miss = setTimeout(() => {
    current.destroy();
    // Far too late: the computer slept or this process was held, and an answer may wait unread. The next probe judges.
    if (Date.now() - asked > ANSWER_MS + 1000) return;
    // Another link since, or this one answered: nothing to drop.
    if (socket !== target || lastData !== seen) return;
    silent = true;
    dropped = target;
    target.destroy();
  }, ANSWER_MS);
  current.on("connect", () => current.write(hello()));
  current.on("data", () => {
    clearTimeout(miss);
    current.destroy();
  });
  current.on("error", () => {});
  current.on("close", () => {
    clearTimeout(miss);
    setTimeout(probe, PROBE_MS);
  });
}
probe();
