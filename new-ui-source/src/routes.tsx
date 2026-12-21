import { lazy } from 'react'
import { createBrowserRouter, Navigate, RouterProvider, useRouteError } from 'react-router-dom'
import RootLayout from './components/layout/RootLayout'
import DashboardLayout from './components/layout/DashboardLayout'
import HomePage from './pages/HomePage'
import { canAccessCourseSettings, canAccessDashboardSection, type DashboardSection, useAuth } from '@/context/AuthContext'
import ErrorDialog from './components/common/ErrorDialog'

// PERF-GUARD:BEGIN lazy-routes | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
// PERF: every page except the dashboard landing page is its own chunk. Before, the first dashboard visit
// downloaded the editor, the setup wizard (SetupPage alone is >3k lines) and the storyboard editor too.
const NewCoursePage = lazy(() => import('./pages/NewCoursePage'))
const SetupPage = lazy(() => import('./pages/SetupPage'))
const CoursePreviewPage = lazy(() => import('./pages/CoursePreviewPage'))
const PageEditorPage = lazy(() => import('./pages/editor/pageEditorPage'))
const StoryboardPage = lazy(() => import('./pages/StoryboardPage'))
const CourseStructureDemoPage = lazy(() => import('./pages/CourseStructureDemoPage'))
const UserManagementPage = lazy(() => import('./pages/UserManagementPage'))
const AssetManagementPage = lazy(() => import('./pages/AssetManagementPage'))
const TemplateManagementPage = lazy(() => import('./pages/TemplateManagementPage'))
const PluginManagementPage = lazy(() => import('./pages/PluginManagementPage'))
// PERF-GUARD:END lazy-routes

function RootRouteError() {
  const error = useRouteError() as Error | null;
  console.error("Route error caught by ErrorBoundary:", error);

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-[var(--life-neutral-020)] px-4">
      <ErrorDialog
        open
        title="Error"
        message="An unexpected error occurred while loading this view."
        debugDetails={error?.message}
        primaryLabel="Reload page"
        secondaryLabel="Back to courses"
        onPrimary={() => window.location.reload()}
        onSecondary={() => { window.location.href = "/new/"; }}
        onClose={() => { window.location.href = "/new/"; }}
      />
    </div>
  );
}

function DashboardSectionGate({
  section,
  children,
}: {
  section: DashboardSection;
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();

  // Not-yet-resolved and not-logged-in-at-all get the same blank screen: the
  // actual "not authenticated" escape is AuthContext's own redirectToLogin()
  // (a real full-page nav, already firing from its effect) - navigating to
  // /dashboard here too would be a no-op when this gate IS /dashboard's own,
  // and a pointless extra hop everywhere else. This gate only needs to act
  // once a user is confirmed, for the permission check below.
  if (loading || !user) {
    return <div className="h-screen w-full bg-[var(--life-neutral-020)]" />;
  }

  if (!canAccessDashboardSection(user, section)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <>{children}</>;
}

function CourseSetupRouteGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  if (loading || !user) {
    return <div className="h-screen w-full bg-[var(--life-neutral-020)]" />;
  }

  if (!canAccessCourseSettings(user)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <>{children}</>;
}

function CourseWorkspaceRouteGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  if (loading || !user) {
    return <div className="h-screen w-full bg-[var(--life-neutral-020)]" />;
  }

  if (!canAccessCourseSettings(user)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <>{children}</>;
}

export const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <RootRouteError />,
    children: [
      {
        // Dashboard shell — Sidebar + Header shared across these routes
        element: <DashboardLayout />,
        children: [
          { path: '/', element: <Navigate to="/dashboard" replace /> },
          { path: '/dashboard', element: <DashboardSectionGate section="my-courses"><HomePage /></DashboardSectionGate> },
          { path: '/shared', element: <DashboardSectionGate section="shared"><HomePage /></DashboardSectionGate> },
          { path: '/users', element: <DashboardSectionGate section="user-management"><UserManagementPage /></DashboardSectionGate> },
          { path: '/plugins', element: <DashboardSectionGate section="plugin-management"><PluginManagementPage /></DashboardSectionGate> },
          { path: '/assets', element: <DashboardSectionGate section="asset-management"><AssetManagementPage /></DashboardSectionGate> },
          { path: '/templates', element: <DashboardSectionGate section="template-management"><TemplateManagementPage /></DashboardSectionGate> },
        ],
      },
      // Full-screen routes (own chrome)
      { path: '/course/new', element: <NewCoursePage /> },
      { path: '/course/new/setup', element: <CourseSetupRouteGate><SetupPage /></CourseSetupRouteGate> },
      { path: '/course/:id/setup', element: <CourseSetupRouteGate><SetupPage /></CourseSetupRouteGate> },
      { path: '/course/:id', element: <CourseWorkspaceRouteGate><PageEditorPage /></CourseWorkspaceRouteGate> },
      { path: '/course/:id/storyboard', element: <CourseWorkspaceRouteGate><StoryboardPage /></CourseWorkspaceRouteGate> },
      { path: '/course/:id/preview', element: <CoursePreviewPage /> },
      { path: '/course-structure-demo', element: <CourseStructureDemoPage /> },
    ],
  },
], {
  // The app is served under Vite's base (/new/ in the engine embed). Strip the
  // trailing slash so client routes resolve relative to it (becomes '' in dev).
  basename: import.meta.env.BASE_URL.replace(/\/$/, ''),
})

export function Routes() {
  return <RouterProvider router={router} />
}
