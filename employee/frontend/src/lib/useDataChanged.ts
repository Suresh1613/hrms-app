import { useEffect, useRef } from 'react'

/** Re-run `fn` whenever the Copilot executes an action that changed data (`cgs:data-changed`). */
export function useDataChanged(fn: () => void) {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => {
    const h = () => ref.current()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [])
}
