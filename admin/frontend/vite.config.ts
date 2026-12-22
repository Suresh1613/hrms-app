import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Security headers for the UI server. `vite` (dev, start-all.ps1 -Dev) needs inline scripts for React Fast Refresh, so
// only the production preview server (start-all.ps1 default) adds the strict Content-Security-Policy.
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_') // '.' = the frontend folder vite runs in
  const api = new URL(env.VITE_API_URL || 'http://localhost:8002').origin
  const ws = env.VITE_WS_URL ? new URL(env.VITE_WS_URL).origin : api.replace(/^http/, 'ws')
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // charts and motion set inline style attributes
    "img-src 'self' data: blob:", // MFA QR codes, receipt / webcam previews
    "font-src 'self' data:",
    `connect-src 'self' ${api} ${ws}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
  return {
    plugins: [react(), tailwindcss()],
    server: { port: 5174, strictPort: true, headers: HEADERS },
    preview: { port: 5174, strictPort: true, headers: { ...HEADERS, 'Content-Security-Policy': csp } },
    build: { chunkSizeWarningLimit: 1600, sourcemap: false },
  }
})
