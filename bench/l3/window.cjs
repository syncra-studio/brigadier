// The hidden instance's window, for a scenario that needs one: it takes the Mockups board's page pictures, as the
// app's own does (app/main/browser/mockupCheck.ts), and has no browser. Run by Electron: window.cjs <data folder>.
const { app, BrowserWindow, session } = require('electron')
const net = require('node:net')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const DATA = process.argv.at(-1)
app.setPath('userData', path.join(DATA, '..', 'window'))
app.dock?.hide()
app.on('window-all-closed', () => {})

const local = (u) => !/^(https?|wss?):/i.test(u) || /^\w+:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(u)
// mockup://<session>/<frame>/<page or file>: the board's own folder.
const file = (u) => { const { host, pathname } = new URL(u); const [, frame, name] = pathname.split('/'); return pathToFileURL(path.join(DATA, 'sessions', host, 'board', frame, name === 'page' ? 'page.html' : name)).href }

async function check(url, viewport) {
  const [width, height] = viewport === 'mobile' ? [393, 852] : [1280, 800]
  const win = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, partition: 'check', backgroundThrottling: false } })
  const errors = []
  win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message) })
  const late = new Promise((_, no) => setTimeout(() => no(new Error('did not load in 15 s')), 15000))
  try {
    await Promise.race([late, (async () => {
      await win.loadURL(url.startsWith('mockup:') ? file(url) : url)
      await win.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 1000)))')
    })()])
    const shot = await win.webContents.capturePage()
    return shot.isEmpty() ? { ok: false, blank: true, fatal: ['No picture of the page could be taken.'], errors, png: null } : { ok: true, blank: false, fatal: [], errors, png: shot.toPNG().toString('base64') }
  } catch (e) {
    return { ok: false, blank: true, fatal: [`The page did not load: ${e.message}`], errors, png: null }
  } finally { win.destroy() }
}

app.whenReady().then(() => {
  session.fromPartition('check').webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !local(url) }))
  const s = net.connect(path.join(DATA, 'daemon.sock'))
  const send = (o) => { const b = Buffer.from(JSON.stringify(o)), h = Buffer.alloc(4); h.writeUInt32BE(b.length); s.write(Buffer.concat([h, b])) }
  let buf = Buffer.alloc(0), n = 1
  s.on('error', (e) => { console.error(String(e)); app.exit(1) })
  s.on('close', () => app.exit(0))
  s.on('connect', () => { const v = Buffer.alloc(4); v.writeUInt32BE(4); s.write(v) })
  s.on('data', (c) => {
    buf = Buffer.concat([buf, c])
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
      const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)))
      buf = buf.subarray(4 + buf.readUInt32BE(0))
      if (m.status === 'running') send({ id: n++, op: 'browser' })
      const call = m.browser
      if (!call?.id) continue
      const done = call.op.op === 'check' ? check(call.op.url, call.op.viewport) : Promise.resolve({ result: 'failed', message: "Brigadier's window isn't open, so its browser can't be used now." })
      done.then((a) => send({ id: n++, op: 'run', args: ['browser', 'answer', call.id, JSON.stringify(a)] }))
    }
  })
})
