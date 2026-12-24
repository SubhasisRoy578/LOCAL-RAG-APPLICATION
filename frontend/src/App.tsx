import { lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from '@/components/layout/AppLayout';
import { AppProvider } from '@/context/AppContext';

// Each page is loaded on demand so the first screen needs less JavaScript.
const DashboardPage = lazy(() =>
  import('@/pages/DashboardPage').then((module) => ({ default: module.DashboardPage })),
);
const WorkspacesPage = lazy(() =>
  import('@/pages/WorkspacesPage').then((module) => ({ default: module.WorkspacesPage })),
);
const DocumentsPage = lazy(() =>
  import('@/pages/DocumentsPage').then((module) => ({ default: module.DocumentsPage })),
);
const SearchPage = lazy(() =>
  import('@/pages/SearchPage').then((module) => ({ default: module.SearchPage })),
);
const InsightsPage = lazy(() =>
  import('@/pages/InsightsPage').then((module) => ({ default: module.InsightsPage })),
);
const FindingsPage = lazy(() =>
  import('@/pages/FindingsPage').then((module) => ({ default: module.FindingsPage })),
);
const AnalyticsPage = lazy(() =>
  import('@/pages/AnalyticsPage').then((module) => ({ default: module.AnalyticsPage })),
);
const BenchmarkPage = lazy(() =>
  import('@/pages/BenchmarkPage').then((module) => ({ default: module.BenchmarkPage })),
);
const BackupPage = lazy(() =>
  import('@/pages/BackupPage').then((module) => ({ default: module.BackupPage })),
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<DashboardPage />} />
            <Route path="workspaces" element={<WorkspacesPage />} />
            <Route path="documents" element={<DocumentsPage />} />
            <Route path="search" element={<SearchPage />} />
            <Route path="insights" element={<InsightsPage />} />
            <Route path="findings" element={<FindingsPage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="benchmark" element={<BenchmarkPage />} />
            <Route path="backup" element={<BackupPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
