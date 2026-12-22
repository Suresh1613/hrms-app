// Portal-specific config. This is the ONLY lib file that differs between the employee and admin apps.
export const PORTAL = 'employee' as const
export const PORTAL_NAME = 'Employee Portal'
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:8001'
export const WS_URL: string = import.meta.env.VITE_WS_URL ?? 'ws://localhost:8001/ws/employee'
export const AI_BASE = '/api/v1/ai'
export const COPILOT_SUGGESTIONS = [
  'Apply casual leave tomorrow for a family function',
  'How many earned leaves can I carry forward?',
  'Mark WFH on Monday and Friday next week',
  'My laptop battery drains fast, raise a ticket',
  'Explain why my TDS is deducted',
  'Open my payslips',
]
export const NOTIFICATIONS_PATH = '/api/v1/profile/notifications'
export const DEMO_ACCOUNTS = [
  { email: 'employee@creativegeniussolutions.in', role: 'EMPLOYEE' },
  { email: 'teamlead@creativegeniussolutions.in', role: 'TEAM_LEAD' },
  { email: 'hrmanager@creativegeniussolutions.in', role: 'HR_MANAGER' },
  { email: 'superadmin@creativegeniussolutions.in', role: 'SUPER_ADMIN' },
]
