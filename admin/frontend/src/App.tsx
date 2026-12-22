import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { AccountGate } from './components/AccountSecurity'
import { CopilotProvider } from './components/Copilot'
import { Shell } from './components/Shell'
import { Empty, PageSkeleton, Toaster } from './components/ui'
import { useAuth } from './lib/auth'
import { WsProvider } from './lib/ws'
import Login from './pages/Login'

const Overview = lazy(() => import('./pages/Overview'))
const CommandCenter = lazy(() => import('./pages/CommandCenter'))
const Employees = lazy(() => import('./pages/Employees'))
const Attendance = lazy(() => import('./pages/Attendance'))
const Leaves = lazy(() => import('./pages/Leaves'))
const Performance = lazy(() => import('./pages/Performance'))
const Lifecycle = lazy(() => import('./pages/Lifecycle'))
const Payroll = lazy(() => import('./pages/Payroll'))
const Expenses = lazy(() => import('./pages/Expenses'))
const Recruitment = lazy(() => import('./pages/Recruitment'))
const Learning = lazy(() => import('./pages/Learning'))
const Assets = lazy(() => import('./pages/Assets'))
const Helpdesk = lazy(() => import('./pages/Helpdesk'))
const Policies = lazy(() => import('./pages/Policies'))
const Audit = lazy(() => import('./pages/Audit'))
const Settings = lazy(() => import('./pages/Settings'))

export default function App() {
  const { user, ready } = useAuth()
  if (!ready)
    return (
      <div className="grid min-h-full place-items-center">
        <div className="grid size-10 animate-pulse place-items-center rounded-[11px] bg-primary text-[13px] font-bold text-primary-foreground">CG</div>
      </div>
    )
  if (!user) return <Login />
  if (user.must_change_password) return <AccountGate kind="password" />
  if (user.mfa_setup_required) return <AccountGate kind="mfa" />
  return (
    <WsProvider>
      <CopilotProvider>
        <Toaster />
        <Suspense fallback={<div className="p-4"><PageSkeleton /></div>}>
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<Overview />} />
              <Route path="ai" element={<CommandCenter />} />
              <Route path="employees" element={<Employees />} />
              <Route path="attendance" element={<Attendance />} />
              <Route path="leaves" element={<Leaves />} />
              <Route path="performance" element={<Performance />} />
              <Route path="lifecycle" element={<Lifecycle />} />
              <Route path="payroll" element={<Payroll />} />
              <Route path="expenses" element={<Expenses />} />
              <Route path="recruitment" element={<Recruitment />} />
              <Route path="learning" element={<Learning />} />
              <Route path="assets" element={<Assets />} />
              <Route path="helpdesk" element={<Helpdesk />} />
              <Route path="policies" element={<Policies />} />
              <Route path="audit" element={user.role === 'SUPER_ADMIN' ? <Audit /> : <Navigate to="/" replace />} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<Empty title="Page not found" hint="Use Ctrl+K to jump anywhere." />} />
            </Route>
          </Routes>
        </Suspense>
      </CopilotProvider>
    </WsProvider>
  )
}
