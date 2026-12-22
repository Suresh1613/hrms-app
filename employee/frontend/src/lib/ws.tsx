import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { getToken, onTokenChange } from './api'
import { WS_URL } from './portal'

export type WsMessage = { type: string; data?: any; request_id?: string; [k: string]: any }
type Handler = (m: WsMessage) => void
interface WsCtx {
  connected: boolean
  send: (m: object) => boolean
  subscribe: (h: Handler) => () => void
}
const Ctx = createContext<WsCtx>(null as unknown as WsCtx)

/** One authenticated socket per tab with auto-reconnect; components subscribe to the message stream. */
export function WsProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false)
  const sock = useRef<WebSocket | null>(null)
  const handlers = useRef(new Set<Handler>())

  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let ping: ReturnType<typeof setInterval> | undefined
    const connect = () => {
      const token = getToken()
      if (!token || stop) return
      // the token goes in the first frame, never the URL (URLs end up in logs, proxies and the console)
      const ws = new WebSocket(WS_URL)
      sock.current = ws
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', token: getToken() ?? token }))
        setConnected(true)
        ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ping' })), 25000)
      }
      ws.onmessage = (e) => {
        try {
          const m = JSON.parse(e.data) as WsMessage
          handlers.current.forEach((h) => h(m))
        } catch {
          /* ignore */
        }
      }
      ws.onclose = () => {
        setConnected(false)
        clearInterval(ping)
        if (!stop) timer = setTimeout(connect, 3000)
      }
    }
    connect()
    const off = onTokenChange((t) => {
      if (t && (!sock.current || sock.current.readyState > 1)) connect()
      if (!t) sock.current?.close()
    })
    return () => {
      stop = true
      off()
      clearTimeout(timer)
      clearInterval(ping)
      const s = sock.current
      if (s?.readyState === WebSocket.CONNECTING) s.onopen = () => s.close()
      else s?.close()
    }
  }, [])

  const value: WsCtx = {
    connected,
    send: (m) => {
      if (sock.current?.readyState === 1) {
        sock.current.send(JSON.stringify(m))
        return true
      }
      return false
    },
    subscribe: (h) => {
      handlers.current.add(h)
      return () => {
        handlers.current.delete(h)
      }
    },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useWs = () => useContext(Ctx)
