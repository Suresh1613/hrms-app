import { BookOpen, Bot, Briefcase, CalendarDays, Clock, FileText, LayoutDashboard, LifeBuoy, Receipt, ScrollText, Settings, Target, UserPlus, Users, Wallet, Workflow, type LucideIcon } from 'lucide-react'
import type { Role } from './auth'

export type NavItem = { path: string; label: string; icon: LucideIcon; roles?: Role[]; section?: string }
export const NAV: NavItem[] = [
  { path: '/', label: 'Org Pulse Overview', icon: LayoutDashboard, section: 'Command' },
  { path: '/ai', label: 'AI Command Center', icon: Bot, section: 'Command' },
  { path: '/employees', label: 'Employees & Org Chart', icon: Users, section: 'People' },
  { path: '/attendance', label: 'Attendance', icon: Clock, section: 'People' },
  { path: '/leaves', label: 'Leave & Holidays', icon: CalendarDays, section: 'People' },
  { path: '/performance', label: 'Performance & OKRs', icon: Target, section: 'People' },
  { path: '/lifecycle', label: 'Onboarding & Exits', icon: Workflow, section: 'People' },
  { path: '/payroll', label: 'Payroll', icon: Wallet, section: 'Finance' },
  { path: '/expenses', label: 'Expenses', icon: Receipt, section: 'Finance' },
  { path: '/recruitment', label: 'Recruitment ATS', icon: UserPlus, section: 'Talent' },
  { path: '/learning', label: 'Learning (LMS)', icon: BookOpen, section: 'Talent' },
  { path: '/assets', label: 'IT Assets', icon: Briefcase, section: 'Operations' },
  { path: '/helpdesk', label: 'Helpdesk', icon: LifeBuoy, section: 'Operations' },
  { path: '/policies', label: 'HR Policies (RAG)', icon: FileText, section: 'Governance' },
  { path: '/audit', label: 'Audit Logs', icon: ScrollText, roles: ['SUPER_ADMIN'], section: 'Governance' },
  { path: '/settings', label: 'Security & Settings', icon: Settings, section: 'Governance' },
]
