/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from './components/AppShell';
import { CreateWorkspaceModal } from './components/CreateWorkspaceModal';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { ActivityPage } from './pages/ActivityPage';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { EditorPage } from './pages/EditorPage';
import { RecoveryPage } from './pages/RecoveryPage';
import { stateSyncService } from './services/stateSyncService';
import type {
  ActivityEvent,
  ActivityEventType,
  AppPage,
  AuthResult,
  SessionState,
  SyncStatus,
  User,
  WorkflowStage,
  Workspace,
} from './types/statesync';

export default function App() {
  const isOnline = useOnlineStatus();
  const prevOnlineRef = useRef(isOnline);

  const [initializing, setInitializing] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activities, setActivities] = useState<ActivityEvent[]>([]);
  const [currentPage, setCurrentPage] = useState<AppPage>('dashboard');
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const skipNextAuthSyncRef = useRef(false);

  const applyRestoredSession = useCallback(
    (savedSession: SessionState | null, loadedWorkspaces: Workspace[]) => {
      if (savedSession) {
        if (
          savedSession.page === 'editor' &&
          savedSession.activeWorkspaceId &&
          loadedWorkspaces.some((w) => w.id === savedSession.activeWorkspaceId)
        ) {
          setCurrentPage('editor');
          setActiveWorkspaceId(savedSession.activeWorkspaceId);
          return;
        }

        if (savedSession.page !== 'editor') {
          setCurrentPage(savedSession.page);
          setActiveWorkspaceId(null);
          return;
        }
      }

      setCurrentPage('dashboard');
      setActiveWorkspaceId(null);
    },
    []
  );

  // Step 1: Instant IndexedDB restoration (never requires Firebase connectivity)
  const restoreFromIndexedDbFirst = useCallback(
    async (currentUser: User, preferredSession?: SessionState | null) => {
      const [localWorkspaces, localActivities, localSession] = await Promise.all([
        stateSyncService.getOfflineWorkspaces(currentUser.id),
        stateSyncService.getOfflineActivities(currentUser.id),
        preferredSession !== undefined
          ? Promise.resolve(preferredSession)
          : stateSyncService.getOfflineSessionState(currentUser.id),
      ]);

      setWorkspaces(localWorkspaces);
      setActivities(localActivities);
      applyRestoredSession(localSession, localWorkspaces);
    },
    [applyRestoredSession]
  );

  // Step 2: Synchronize pending offline changes & refresh from Firestore when online
  const syncWithCloud = useCallback(
    async (currentUser: User, allowSessionOverride = true) => {
      if (!navigator.onLine) return;

      setIsSyncing(true);
      try {
        const syncedWorkspaces = await stateSyncService.syncPendingOfflineWork(
          currentUser.id
        );
        const [freshActivities, remoteSession] = await Promise.all([
          stateSyncService.getActivities(currentUser.id),
          stateSyncService.getSessionState(currentUser.id),
        ]);

        setWorkspaces(syncedWorkspaces);
        setActivities(freshActivities);

        if (allowSessionOverride && remoteSession) {
          applyRestoredSession(remoteSession, syncedWorkspaces);
        }
      } catch (err) {
        console.error('Background cloud sync deferred:', err);
      } finally {
        setIsSyncing(false);
      }
    },
    [applyRestoredSession]
  );

  // Observe persistent Firebase Authentication session across refreshes and closures
  useEffect(() => {
    let active = true;
    const unsubscribe = stateSyncService.onAuthStateChanged((authUser) => {
      if (!active) return;

      if (!authUser) {
        setUser(null);
        setWorkspaces([]);
        setActivities([]);
        setCurrentPage('dashboard');
        setActiveWorkspaceId(null);
        setInitializing(false);
        return;
      }

      if (skipNextAuthSyncRef.current) {
        skipNextAuthSyncRef.current = false;
        setUser(authUser);
        setInitializing(false);
        return;
      }

      setUser(authUser);
      void restoreFromIndexedDbFirst(authUser).then(() => {
        if (!active) return;
        // Render locally restored workspaces immediately without waiting for network
        setInitializing(false);

        if (navigator.onLine) {
          void syncWithCloud(authUser, true);
        }
      });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [restoreFromIndexedDbFirst, syncWithCloud]);

  // Real-time Firestore listeners for cross-device sync (only active when online)
  useEffect(() => {
    if (!user?.id || !isOnline) return;

    const unsubWorkspaces = stateSyncService.subscribeToWorkspaces(
      user.id,
      (syncedWorkspaces) => {
        setWorkspaces(syncedWorkspaces);
      }
    );

    const unsubActivities = stateSyncService.subscribeToActivities(
      user.id,
      (syncedActivities) => {
        setActivities(syncedActivities);
      }
    );

    return () => {
      unsubWorkspaces();
      unsubActivities();
    };
  }, [user?.id, isOnline]);

  // Automatically synchronize pending IndexedDB edits when internet returns
  useEffect(() => {
    const wasOffline = !prevOnlineRef.current;
    prevOnlineRef.current = isOnline;

    if (wasOffline && isOnline && user) {
      void syncWithCloud(user, false);
    }
  }, [isOnline, syncWithCloud, user]);

  const handleAuthenticated = async (result: AuthResult) => {
    skipNextAuthSyncRef.current = true;
    setUser(result.user);
    await restoreFromIndexedDbFirst(result.user, result.restoredSession);
    if (navigator.onLine) {
      await syncWithCloud(result.user, result.restoredSession === null);
    }
  };

  const handleNavigate = useCallback(
    (page: AppPage, workspaceId?: string) => {
      const targetWorkspaceId =
        page === 'editor' ? (workspaceId ?? activeWorkspaceId) : null;

      if (page === 'editor' && !targetWorkspaceId) {
        setCurrentPage('dashboard');
        setActiveWorkspaceId(null);
        if (user) {
          void stateSyncService.saveSessionState(user.id, 'dashboard', null, isOnline);
        }
        return;
      }

      setCurrentPage(page);
      setActiveWorkspaceId(targetWorkspaceId);

      if (user) {
        void stateSyncService.saveSessionState(
          user.id,
          page,
          targetWorkspaceId,
          isOnline
        );
      }
    },
    [activeWorkspaceId, isOnline, user]
  );

  const handleOpenWorkspace = useCallback(
    (workspaceId: string) => {
      handleNavigate('editor', workspaceId);
    },
    [handleNavigate]
  );

  const handleCreateWorkspace = async (title: string, stage: WorkflowStage) => {
    if (!user) return;
    const { workspace, activity } = await stateSyncService.createWorkspace(
      user.id,
      title,
      stage,
      isOnline
    );

    setWorkspaces((prev) => {
      const filtered = prev.filter((w) => w.id !== workspace.id);
      return [workspace, ...filtered];
    });
    setActivities((prev) => {
      const filtered = prev.filter((a) => a.id !== activity.id);
      return [activity, ...filtered];
    });
    handleNavigate('editor', workspace.id);
  };

  const handleSaveWorkspace = useCallback(
    async (
      updated: Workspace,
      options?: {
        recordSaveEvent?: boolean;
        eventType?: ActivityEventType;
        eventDescription?: string;
      }
    ): Promise<Workspace> => {
      const { workspace: saved, activity } = await stateSyncService.saveWorkspace(
        updated,
        isOnline,
        options
      );

      setWorkspaces((prev) => {
        const filtered = prev.filter((w) => w.id !== saved.id);
        return [saved, ...filtered];
      });

      if (activity) {
        setActivities((prev) => {
          const filtered = prev.filter((a) => a.id !== activity.id);
          return [activity, ...filtered];
        });
      }

      return saved;
    },
    [isOnline]
  );

  const handleDeleteWorkspace = async (workspaceId: string) => {
    if (!user) return;
    await stateSyncService.deleteWorkspace(user.id, workspaceId, isOnline);
    setWorkspaces((prev) => prev.filter((w) => w.id !== workspaceId));

    if (activeWorkspaceId === workspaceId) {
      handleNavigate('dashboard');
    }
  };

  const handleResumeWorkspace = async (workspace: Workspace) => {
    if (!user) return;
    const activity = await stateSyncService.recordActivity(
      {
        userId: user.id,
        workspaceId: workspace.id,
        workspaceTitle: workspace.title,
        type: 'recovered',
        stage: workspace.stage,
        description: 'Resumed unfinished workspace from Recovery Center',
        offlineSaved: !isOnline,
      },
      isOnline
    );
    setActivities((prev) => {
      const filtered = prev.filter((a) => a.id !== activity.id);
      return [activity, ...filtered];
    });
    handleNavigate('editor', workspace.id);
  };

  const handleLogout = async () => {
    await stateSyncService.logout();
    setUser(null);
    setWorkspaces([]);
    setActivities([]);
    setCurrentPage('dashboard');
    setActiveWorkspaceId(null);
  };

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId]
  );

  const unfinishedCount = useMemo(
    () => workspaces.filter((w) => w.stage !== 'Completed').length,
    [workspaces]
  );

  const pendingSyncCount = useMemo(
    () => workspaces.filter((w) => w.pendingOfflineSync).length,
    [workspaces]
  );

  const syncStatus: SyncStatus = !isOnline
    ? 'offline'
    : isSyncing
      ? 'syncing'
      : pendingSyncCount > 0
        ? 'sync_pending'
        : 'synced';

  if (initializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white text-sm text-slate-600">
        Restoring StateSync Web session...
      </div>
    );
  }

  if (!user) {
    return <AuthPage onAuthenticated={handleAuthenticated} />;
  }

  return (
    <>
      <AppShell
        user={user}
        currentPage={currentPage}
        activeWorkspace={activeWorkspace}
        workspaces={workspaces}
        unfinishedCount={unfinishedCount}
        syncStatus={syncStatus}
        pendingSyncCount={pendingSyncCount}
        onNavigate={handleNavigate}
        onOpenCreateModal={() => setIsCreateModalOpen(true)}
        onLogout={handleLogout}
      >
        {currentPage === 'dashboard' && (
          <DashboardPage
            user={user}
            workspaces={workspaces}
            syncStatus={syncStatus}
            pendingSyncCount={pendingSyncCount}
            onOpenWorkspace={handleOpenWorkspace}
            onNavigate={handleNavigate}
            onOpenCreateModal={() => setIsCreateModalOpen(true)}
            onDeleteWorkspace={handleDeleteWorkspace}
          />
        )}

        {currentPage === 'editor' && activeWorkspace && (
          <EditorPage
            workspace={activeWorkspace}
            isOnline={isOnline}
            onSaveWorkspace={handleSaveWorkspace}
            onBackToDashboard={() => handleNavigate('dashboard')}
          />
        )}

        {currentPage === 'editor' && !activeWorkspace && (
          <DashboardPage
            user={user}
            workspaces={workspaces}
            syncStatus={syncStatus}
            pendingSyncCount={pendingSyncCount}
            onOpenWorkspace={handleOpenWorkspace}
            onNavigate={handleNavigate}
            onOpenCreateModal={() => setIsCreateModalOpen(true)}
            onDeleteWorkspace={handleDeleteWorkspace}
          />
        )}

        {currentPage === 'recovery' && (
          <RecoveryPage
            workspaces={workspaces}
            onResumeWorkspace={handleResumeWorkspace}
            onOpenCreateModal={() => setIsCreateModalOpen(true)}
          />
        )}

        {currentPage === 'activity' && (
          <ActivityPage
            activities={activities}
            workspaces={workspaces}
            onOpenWorkspace={handleOpenWorkspace}
          />
        )}
      </AppShell>

      <CreateWorkspaceModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onCreate={handleCreateWorkspace}
      />
    </>
  );
}
