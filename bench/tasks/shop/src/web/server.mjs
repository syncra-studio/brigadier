import http from 'node:http'
import { ordersPage } from './orders-page.mjs'
import { styles } from './styles.mjs'

const pages = { '/orders': ordersPage }

export function serve() {
  const port = Number(process.env.PORT) || 4080
  http
    .createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname === '/') return res.writeHead(302, { location: '/orders' }).end()
      if (url.pathname === '/shop.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(styles)
      const page = pages[url.pathname]
      if (!page) return res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
      try {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(url.searchParams))
      } catch (e) {
        console.error(e)
        res.writeHead(500, { 'content-type': 'text/plain' }).end('Something went wrong')
      }
    })
    .listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/orders`))
}
