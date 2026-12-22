import { BarChart3, BookOpen, Briefcase, CalendarDays, Clock, Compass, HeartPulse, LayoutDashboard, LifeBuoy, Receipt, Target, User, Users, Wallet, type LucideIcon } from 'lucide-react'
import type { Role } from './auth'

export type NavItem = { path: string; label: string; icon: LucideIcon; roles?: Role[]; section?: string }
export const NAV: NavItem[] = [
  { path: '/', label: 'Dashboard', icon: LayoutDashboard, section: 'Me' },
  { path: '/attendance', label: 'Attendance & Roster', icon: Clock, section: 'Me' },
  { path: '/leaves', label: 'Leave', icon: CalendarDays, section: 'Me' },
  { path: '/payroll', label: 'Payslips & Tax', icon: Wallet, section: 'Me' },
  { path: '/performance', label: 'OKRs & Performance', icon: Target, section: 'Me' },
  { path: '/expenses', label: 'Expenses', icon: Receipt, section: 'Me' },
  { path: '/assets', label: 'My IT Assets', icon: Briefcase, section: 'Me' },
  { path: '/helpdesk', label: 'Helpdesk', icon: LifeBuoy, section: 'Me' },
  { path: '/learning', label: 'Learning', icon: BookOpen, section: 'Me' },
  { path: '/career', label: 'AI Career Coach', icon: Compass, section: 'AI' },
  { path: '/wellness', label: 'AI Wellness', icon: HeartPulse, section: 'AI' },
  { path: '/team', label: 'My Team', icon: BarChart3, roles: ['TEAM_LEAD', 'HR_MANAGER', 'SUPER_ADMIN'], section: 'Lead' },
  { path: '/directory', label: 'Directory & Org Chart', icon: Users, section: 'Company' },
  { path: '/profile', label: 'Profile & Security', icon: User, section: 'Company' },
]
