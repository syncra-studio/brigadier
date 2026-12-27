// Opens pages as a user's browser would and says what is on them. electron page.cjs <steps.json> <out.json>
// A step: { url, width, ids, type?, click? } → { ids: { <id>: { text, top, inside } }, above, text, url }
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const [steps, out] = process.argv.slice(-2)
app.setPath('userData', `${out}.profile`)
app.dock?.hide()
app.on('window-all-closed', () => {})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function look(ids) {
  const texts = []
  for (const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); w.nextNode();) {
    const r = document.createRange()
    r.selectNodeContents(w.currentNode)
    const b = r.getBoundingClientRect(), text = w.currentNode.data.trim()
    if (text && b.width && b.height && w.currentNode.parentElement.checkVisibility({ visibilityProperty: true, opacityProperty: true })) texts.push({ node: w.currentNode, text, b })
  }
  const has = (el, id) => new RegExp(`(?<![\\d-])${id}(?!\\d)`).test(el.innerText ?? el.data)
  const found = {}
  let first = Infinity
  for (const id of ids) {
    const at = texts.find((t) => has(t.node, id))
    if (!at) continue
    // Its row: the largest element around its number that holds no other order.
    let row = at.node.parentElement
    while (row.parentElement !== document.body && !ids.some((o) => o !== id && has(row.parentElement, o))) row = row.parentElement
    const mine = texts.filter((t) => row.contains(t.node)), top = row.getBoundingClientRect().top + scrollY
    first = Math.min(first, top)
    found[id] = { text: row.innerText, top, inside: mine.filter((t) => t.b.left >= -1 && t.b.right <= innerWidth + 1).map((t) => t.text).join(' ') }
  }
  return { ids: found, above: texts.filter((t) => t.b.top + scrollY < first).map((t) => t.text).join(' '), text: document.body.innerText, url: location.href, sideways: document.scrollingElement.scrollWidth > innerWidth + 1 }
}

app.whenReady().then(async () => {
  const said = []
  for (const s of JSON.parse(fs.readFileSync(steps, 'utf8'))) {
    const win = new BrowserWindow({ show: false, width: s.width, height: 900, useContentSize: true, webPreferences: { offscreen: true, sandbox: true } })
    const js = (code) => win.webContents.executeJavaScript(code)
    try {
      await win.loadURL(s.url)
      // The width asked for, whatever the smallest window here may be; as a page that can't be zoomed out.
      win.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: s.width, height: 900 }, viewSize: { width: s.width, height: 900 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, scale: 1 })
      win.webContents.focus()
      await sleep(400)
      if (s.type) {
        if (!(await js(`(() => { const i = [...document.querySelectorAll('input')].find((i) => ['search', 'text'].includes(i.type) && i.checkVisibility()); i?.focus(); i?.select(); return !!i })()`))) throw new Error('there is no search box')
        await win.webContents.insertText(s.type)
        await sleep(200)
        for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Return' })
        await sleep(1000)
      }
      if (s.click) {
        if (!(await js(`(() => { const a = [...document.querySelectorAll('a, button, tr, td, [role=link]')].findLast((a) => a.innerText.includes(${JSON.stringify(s.click)})); a?.click(); return !!a })()`))) throw new Error(`nothing to click says ${s.click}`)
        await sleep(1000)
      }
      said.push(await js(`(${look})(${JSON.stringify(s.ids)})`))
    } catch (e) { said.push({ error: String(e.message ?? e), ids: {}, above: '', text: '', url: '' }) }
    win.destroy()
  }
  fs.writeFileSync(out, JSON.stringify(said))
  app.exit(0)
})
