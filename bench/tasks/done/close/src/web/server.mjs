import http from 'node:http'
import { verifyCloses } from '../close.mjs'
import { loadOptional } from '../data.mjs'
import { apiOrders } from './api.mjs'
import { closeListPage, closeMonthPage } from './close-page.mjs'
import { customerPage } from './customer-page.mjs'
import { ordersPage } from './orders-page.mjs'
import { styles } from './styles.mjs'

const send = (res, status, type, body) => res.writeHead(status, { 'content-type': `${type}; charset=utf-8` }).end(body)

function answer(url, res) {
  if (url.pathname === '/') return res.writeHead(302, { location: '/orders' }).end()
  if (url.pathname === '/shop.css') return send(res, 200, 'text/css', styles)
  if (url.pathname === '/orders') return send(res, 200, 'text/html', ordersPage(url.searchParams))
  if (url.pathname === '/close') return send(res, 200, 'text/html', closeListPage())
  const closeMonth = /^\/close\/(\d{4}-\d{2})$/.exec(url.pathname)?.[1]
  if (closeMonth) {
    const page = closeMonthPage(closeMonth)
    return page ? send(res, 200, 'text/html', page) : send(res, 404, 'text/plain', 'Not found')
  }
  if (url.pathname === '/api/close') {
    const list = verifyCloses(loadOptional('closes', []))
    return send(res, 200, 'application/json', JSON.stringify(list))
  }
  if (url.pathname === '/api/orders') {
    let list
    try {
      list = apiOrders(url.searchParams)
    } catch (e) {
      return send(res, 400, 'application/json', JSON.stringify({ error: e.message }))
    }
    return send(res, 200, 'application/json', JSON.stringify(list))
  }
  const id = /^\/customers\/(\w+)$/.exec(url.pathname)?.[1]
  const page = id && customerPage(id)
  return page ? send(res, 200, 'text/html', page) : send(res, 404, 'text/plain', 'Not found')
}

export function serve() {
  const port = Number(process.env.PORT) || 4080
  http
    .createServer((req, res) => {
      try {
        answer(new URL(req.url, 'http://localhost'), res)
      } catch (e) {
        console.error(e)
        send(res, 500, 'text/plain', 'Something went wrong')
      }
    })
    .listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/orders`))
}
