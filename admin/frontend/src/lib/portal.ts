// Portal-specific config. This is the ONLY lib file that differs between the employee and admin apps (plus nav.ts).
export const PORTAL = 'admin' as const
export const PORTAL_NAME = 'Admin Portal · AI Command Center'
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:8002'
export const WS_URL: string = import.meta.env.VITE_WS_URL ?? 'ws://localhost:8002/ws/admin'
export const AI_BASE = '/api/v1/admin/ai'
export const NOTIFICATIONS_PATH = '/api/v1/admin/notifications'
export const COPILOT_SUGGESTIONS = [
  'Which departments have the highest flight risk?',
  'Generate an appraisal letter for CGS-0120',
  'Create a requisition for Senior React Engineer in Software Engineering with 2 openings',
  'Schedule a technical interview for candidate 5 tomorrow at 3 pm',
  'What is our WFH policy for hybrid employees?',
  'Open payroll',
]
export const DEMO_ACCOUNTS = [
  { email: 'superadmin@creativegeniussolutions.in', role: 'SUPER_ADMIN' },
  { email: 'hrmanager@creativegeniussolutions.in', role: 'HR_MANAGER' },
]
