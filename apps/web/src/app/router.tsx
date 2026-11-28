import type { ComponentType } from "react";
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from "react-router-dom";

import { LoadingScreen } from "../components/LoadingScreen";
import { useAuth } from "../features/auth/AuthContext";
import { MoveResultHost } from "../features/projects/MoveResultDialog";
import { ProjectLayout } from "./layout/ProjectLayout";
import { WorkspaceLayout } from "./layout/WorkspaceLayout";

import { rememberReturnPath } from "../lib/return-path";
import { DraftNavigationProvider } from "../lib/draft-navigation";
import { ScrollToTop } from "../lib/ScrollToTop";
import { RouteError } from "./RouteError";

function RootLayout() {
  return (
    <DraftNavigationProvider>
      <ScrollToTop />
      <Outlet />
      <MoveResultHost />
    </DraftNavigationProvider>
  );
}

function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();

  if (status === "loading") {
    return <LoadingScreen />;
  }
  if (status === "unauthenticated") {
    // A shared /join?code=… link should still be where they end up after signing in.
    rememberReturnPath(`${location.pathname}${location.search}${location.hash}`);
    return <Navigate to="/login" replace />;
  }
  return <Outlet />;
}

// Each page is its own chunk, fetched the first time its route is visited. Imported
// eagerly, every screen - the canvas, the ticket views and pdf.js with them - was one
// bundle a reviewer downloaded before even the sign-in page could render.
// "../ai" keeps the workspace; the query keeps a chosen client from an old link.
function McpRedirect() {
  const { search } = useLocation();
  return <Navigate to={`../ai${search}#connect`} replace />;
}

function page<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) {
  // A chunk that fails to load (an old tab after a deploy) lands in RouteError at the
  // destination URL, which reloads into the new build there.
  return async () => ({ Component: (await load())[name] });
}

// Full route tree (05-Frontend-Architecture.md §5.2) fills in as later milestones
// add the board/page-detail screens.
const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <RouteError />,
    children: [
      { path: "/login", lazy: page(() => import("../features/auth/LoginPage"), "LoginPage") },
      { path: "/privacy", lazy: page(() => import("../features/pages/PublicInfoPages"), "PrivacyPage") },
      { path: "/support", lazy: page(() => import("../features/pages/PublicInfoPages"), "SupportPage") },
      {
        path: "/auth/callback",
        lazy: page(() => import("../features/auth/AuthCallbackPage"), "AuthCallbackPage"),
      },
      {
        path: "/integrations/clickup/callback",
        lazy: page(
          () => import("../features/integrations/ClickUpOAuthCallbackPage"),
          "ClickUpOAuthCallbackPage",
        ),
      },
      {
        path: "/integrations/jira/callback",
        lazy: page(
          () => import("../features/integrations/JiraOAuthCallbackPage"),
          "JiraOAuthCallbackPage",
        ),
      },
      {
        path: "/integrations/asana/callback",
        lazy: page(
          () => import("../features/integrations/AsanaOAuthCallbackPage"),
          "AsanaOAuthCallbackPage",
        ),
      },
      // Guest reviewer entry - no dashboard chrome, no member auth (05-Frontend-Architecture.md §5.2).
      {
        path: "/review/:shareToken",
        lazy: page(() => import("../features/review/ReviewEntryPage"), "ReviewEntryPage"),
      },
      {
        element: <RequireAuth />,
        children: [
          {
            path: "/",
            lazy: page(
              () => import("../features/workspaces/WorkspacePickerPage"),
              "WorkspacePickerPage",
            ),
          },
          {
            path: "/join",
            lazy: page(
              () => import("../features/workspaces/JoinWorkspacePage"),
              "JoinWorkspacePage",
            ),
          },
          {
            path: "/w/:workspaceSlug",
            element: <WorkspaceLayout />,
            children: [
              { index: true, lazy: page(() => import("../features/projects/ProjectsPage"), "ProjectsPage") },
              { path: "tickets", lazy: page(() => import("../features/tickets/TicketsPage"), "TicketsPage") },
              { path: "clients", lazy: page(() => import("../features/clients/ClientsPage"), "ClientsPage") },
              { path: "activity", lazy: page(() => import("../features/activity/ActivityPage"), "ActivityPage") },
              // AI credit usage went with Backline's own AI.
              { path: "usage", element: <Navigate to="../ai" replace /> },
              // The MCP server page is now part of AI; keep old links working.
              { path: "mcp", element: <McpRedirect /> },
              { path: "members", lazy: page(() => import("../features/workspaces/MembersPage"), "MembersPage") },
              { path: "billing", lazy: page(() => import("../features/workspaces/BillingPage"), "BillingPage") },
              { path: "settings", lazy: page(() => import("../features/workspaces/SettingsPage"), "SettingsPage") },
              {
                path: "integrations",
                lazy: page(() => import("../features/integrations/IntegrationsPage"), "IntegrationsPage"),
              },
              {
                path: "extensions",
                lazy: page(
                  () => import("../features/extension-tokens/ExtensionSettingsPage"),
                  "ExtensionSettingsPage",
                ),
              },
              {
                path: "ai",
                lazy: page(() => import("../features/ai/AiPage"), "AiPage"),
              },
              {
                path: "keys",
                lazy: page(() => import("../features/api-keys/ApiKeysPage"), "ApiKeysPage"),
              },
              // Legacy path - redirect to renamed route so existing bookmarks keep working
              { path: "extension", element: <Navigate to="../extensions" replace /> },
            ],
          },
          {
            path: "/w/:workspaceSlug/p/:projectId",
            element: <ProjectLayout />,
            children: [
              {
                index: true,
                lazy: page(() => import("../features/projects/ProjectOverviewPage"), "ProjectOverviewPage"),
              },
              { path: "board", lazy: page(() => import("../features/board/BoardPage"), "BoardPage") },
              { path: "report", lazy: page(() => import("../features/reports/ReviewReportPage"), "ReviewReportPage") },
              {
                path: "share-links",
                lazy: page(() => import("../features/share-links/ShareLinksPage"), "ShareLinksPage"),
              },
            ],
          },
        ],
      },
      // Outside RequireAuth: an unknown address shows "Page not found" without asking a
      // signed-out visitor to sign in first (and landing them on it afterwards) (TDR-0234).
      { path: "*", lazy: page(() => import("../features/pages/NotFoundPage"), "NotFoundPage") },
    ],
  },
]);

export function AppRouter() {
  // Shown while the first route's chunk loads; later navigations keep the current
  // page on screen until the next one is ready.
  return <RouterProvider router={router} fallbackElement={<LoadingScreen />} />;
}
