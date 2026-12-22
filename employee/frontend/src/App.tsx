import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { AccountGate } from './components/AccountSecurity'
import { CopilotProvider } from './components/Copilot'
import { Shell } from './components/Shell'
import { Empty, PageSkeleton, Toaster } from './components/ui'
import { isLead, useAuth } from './lib/auth'
import { WsProvider } from './lib/ws'
import Login from './pages/Login'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Attendance = lazy(() => import('./pages/Attendance'))
const Leaves = lazy(() => import('./pages/Leaves'))
const Payroll = lazy(() => import('./pages/Payroll'))
const Performance = lazy(() => import('./pages/Performance'))
const Expenses = lazy(() => import('./pages/Expenses'))
const Assets = lazy(() => import('./pages/Assets'))
const Helpdesk = lazy(() => import('./pages/Helpdesk'))
const Learning = lazy(() => import('./pages/Learning'))
const Career = lazy(() => import('./pages/Career'))
const Wellness = lazy(() => import('./pages/Wellness'))
const Team = lazy(() => import('./pages/Team'))
const Directory = lazy(() => import('./pages/Directory'))
const Profile = lazy(() => import('./pages/Profile'))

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
              <Route index element={<Dashboard />} />
              <Route path="attendance" element={<Attendance />} />
              <Route path="leaves" element={<Leaves />} />
              <Route path="payroll" element={<Payroll />} />
              <Route path="performance" element={<Performance />} />
              <Route path="expenses" element={<Expenses />} />
              <Route path="assets" element={<Assets />} />
              <Route path="helpdesk" element={<Helpdesk />} />
              <Route path="learning" element={<Learning />} />
              <Route path="career" element={<Career />} />
              <Route path="wellness" element={<Wellness />} />
              <Route path="team" element={isLead(user.role) ? <Team /> : <Navigate to="/" replace />} />
              <Route path="directory" element={<Directory />} />
              <Route path="profile" element={<Profile />} />
              <Route path="*" element={<Empty title="Page not found" hint="Use Ctrl+K to jump anywhere." />} />
            </Route>
          </Routes>
        </Suspense>
      </CopilotProvider>
    </WsProvider>
  )
}
