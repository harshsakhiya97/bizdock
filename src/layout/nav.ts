import { Building2, HardDrive, LayoutGrid, Mail, PlugZap, Sparkles, User, type LucideIcon } from 'lucide-react'

/** `count`: a live number shown on the item (mail = unread conversations) */
export type NavItem = { to: string; label: string; icon: LucideIcon; count?: 'mail' }

export const navSections: { title: string; items: NavItem[] }[] = [
  { title: 'General', items: [{ to: '/dashboard', label: 'Dashboard', icon: LayoutGrid }] },
  {
    title: 'Platform',
    items: [
      { to: '/clients', label: 'Clients', icon: Building2 },
      { to: '/email', label: 'Email', icon: Mail, count: 'mail' },
      { to: '/drive', label: 'Drive', icon: HardDrive },
    ],
  },
  { title: 'Settings', items: [{ to: '/connections', label: 'System Connections', icon: PlugZap }] },
  { title: 'Account', items: [{ to: '/profile', label: 'My Profile', icon: User }] },
]

type Meta = { title: string; crumb: string; icon: LucideIcon }

/** Top bar title + breadcrumb for each page. */
export const pageMeta: Record<string, Meta> = {
  '/dashboard': { title: 'Dashboard', crumb: 'Overview', icon: LayoutGrid },
  '/clients': { title: 'Clients', crumb: 'Overview', icon: Building2 },
  '/profile': { title: 'My Profile', crumb: 'Overview', icon: User },
  '/email': { title: 'Email', crumb: 'Inbox', icon: Mail },
  '/connections': { title: 'System Connections', crumb: 'Overview', icon: PlugZap },
  '/drive': { title: 'Drive', crumb: 'BizDock Drive', icon: HardDrive },
  '/whats-new': { title: "What's New", crumb: 'Version history', icon: Sparkles },
  '/whats-new/git': { title: "What's New", crumb: 'Git graph', icon: Sparkles },
}

export function metaFor(pathname: string): Meta {
  if (pageMeta[pathname]) return pageMeta[pathname]
  if (pathname.startsWith('/email/')) return { title: 'Email', crumb: 'Conversation', icon: Mail }
  if (pathname.startsWith('/clients/')) return { title: 'Clients', crumb: 'Client details', icon: Building2 }
  return pageMeta['/dashboard']
}

/** Phone tab bar: short names for the main pages. */
export const tabNames: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/clients': 'Clients',
  '/email': 'Email',
  '/profile': 'Profile',
}
