import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { AuthProvider } from '@/auth/AuthProvider'
import { RequireAuth } from '@/auth/RequireAuth'
import { AppLayout } from '@/layout/AppLayout'
import { DashboardPage } from '@/pages/Dashboard'
import { LoginPage } from '@/pages/Login'
import { ProfilePage } from '@/pages/Profile'
import { WhatsNewPage } from '@/pages/WhatsNew'
import { GitGraphPage } from '@/pages/GitGraph'
import { TenantDetailPage } from '@/tenants/TenantDetailPage'
import { TenantsPage } from '@/tenants/TenantsPage'
import { EmailPage } from '@/mail/EmailPage'
import { ConnectionsPage } from '@/connections/ConnectionsPage'
import { DrivePage } from '@/drive/DrivePage'

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireAuth />}>
            <Route element={<AppLayout />}>
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/clients" element={<TenantsPage />} />
              <Route path="/clients/:id" element={<TenantDetailPage />} />
              <Route path="/email/*" element={<EmailPage />} />
              <Route path="/connections" element={<ConnectionsPage />} />
              <Route path="/drive" element={<DrivePage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/whats-new" element={<WhatsNewPage />} />
              <Route path="/whats-new/git" element={<GitGraphPage />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
