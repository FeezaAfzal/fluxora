import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase.ts';
import type { ExecutionPreference } from '../shared/engineContracts.ts';
import type {
  ActiveJobStatus,
  HistoryRecord,
  PageId,
  ProcessedFileArtifact,
  ProcessingResultPayload,
  SavedFileRecord,
  UserPreferences,
} from '../shared/types.ts';
import { getToolById } from '../shared/toolRegistry.ts';
import { DEFAULT_BROWSER_MAX_MB } from '../services/jobManager.ts';

export interface EngineCapabilities {
  sharp: boolean;
  imagemagick?: boolean;
  compressionEngine?: boolean;
  pdfLib: boolean;
  pdfJs?: boolean;
  ghostscript?: boolean;
  libreoffice?: boolean;
  jszip: boolean;
  qrcode: boolean;
  ffmpeg: boolean;
  gemini: boolean;
  voiceCloningProvider?: boolean;
  removeBgApi?: boolean;
  clipdropApi?: boolean;
}

export interface RuntimeLimits {
  maxUploadSizeMb: number;
  maxUploadSizeBytes: number;
  maxFilesPerRequest: number;
}

interface WorkspaceContextValue {
  user: User | null;
  authReady: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  preferences: UserPreferences;
  updatePreferences: (partial: Partial<UserPreferences>) => Promise<void>;
  executionPreference: ExecutionPreference;
  setExecutionPreference: (pref: ExecutionPreference) => void;
  browserMaxFileMb: number;
  setBrowserMaxFileMb: (mb: number) => void;
  runtimeLimits: RuntimeLimits;
  toggleFavorite: (toolId: string) => Promise<void>;
  recordToolUsed: (toolId: string) => Promise<void>;
  history: HistoryRecord[];
  savedFiles: SavedFileRecord[];
  localArtifactBlobs: Record<string, ProcessedFileArtifact>;
  activeJobs: ActiveJobStatus[];
  addActiveJob: (job: ActiveJobStatus) => void;
  updateActiveJob: (id: string, patch: Partial<ActiveJobStatus>) => void;
  recordCompletedJob: (result: ProcessingResultPayload) => Promise<void>;
  recordFailedJob: (params: {
    toolId: string;
    fileName: string;
    sourceFormat: string;
    outputFormat: string;
    originalSizeBytes: number;
    errorMessage: string;
    durationMs: number;
  }) => Promise<void>;
  deleteHistoryItem: (id: string) => Promise<void>;
  deleteSavedFile: (id: string) => Promise<void>;
  activePage: PageId;
  selectedToolId: string | null;
  navigateTo: (page: PageId, toolId?: string) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  capabilities: EngineCapabilities | null;
  droppedFileSeed: File[] | null;
  setDroppedFileSeed: (files: File[] | null) => void;
}

const LOCAL_PREFS_KEY = 'fluxora_guest_preferences_v1';
const LOCAL_HYBRID_KEY = 'fluxora_hybrid_settings_v1';

const DEFAULT_PREFERENCES: UserPreferences = {
  userId: 'guest',
  theme: 'dark',
  defaultImageFormat: 'webp',
  defaultImageQuality: 85,
  autoDeleteAfterDownload: false,
  retentionMinutes: 60,
  favoriteToolIds: ['image-compress', 'pdf-merge', 'audio-transcribe', 'video-to-mp3'],
  recentToolIds: ['image-convert', 'image-compress', 'images-to-pdf'],
};

const DEFAULT_LIMITS: RuntimeLimits = {
  maxUploadSizeMb: 50,
  maxUploadSizeBytes: 50 * 1024 * 1024,
  maxFilesPerRequest: 30,
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'item_id';
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_PREFS_KEY);
      if (saved) return { ...DEFAULT_PREFERENCES, ...JSON.parse(saved) };
    } catch {
      // ignore localStorage read issues
    }
    return DEFAULT_PREFERENCES;
  });

  const [executionPreference, setExecutionPreferenceState] = useState<ExecutionPreference>(() => {
    try {
      const raw = localStorage.getItem(LOCAL_HYBRID_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (['auto', 'browser', 'cloud'].includes(parsed.executionPreference)) {
          return parsed.executionPreference;
        }
      }
    } catch {
      // ignore
    }
    return 'auto';
  });

  const [browserMaxFileMb, setBrowserMaxFileMbState] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(LOCAL_HYBRID_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const val = Number(parsed.browserMaxFileMb);
        if (Number.isFinite(val) && val >= 1 && val <= 50) return val;
      }
    } catch {
      // ignore
    }
    return DEFAULT_BROWSER_MAX_MB;
  });

  const [runtimeLimits, setRuntimeLimits] = useState<RuntimeLimits>(DEFAULT_LIMITS);
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [savedFiles, setSavedFiles] = useState<SavedFileRecord[]>([]);
  const [localArtifactBlobs, setLocalArtifactBlobs] = useState<Record<string, ProcessedFileArtifact>>({});
  const [activeJobs, setActiveJobs] = useState<ActiveJobStatus[]>([]);
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [droppedFileSeed, setDroppedFileSeed] = useState<File[] | null>(null);

  const persistHybrid = (pref: ExecutionPreference, mb: number) => {
    try {
      localStorage.setItem(
        LOCAL_HYBRID_KEY,
        JSON.stringify({ executionPreference: pref, browserMaxFileMb: mb }),
      );
    } catch {
      // ignore
    }
  };

  const setExecutionPreference = (pref: ExecutionPreference) => {
    setExecutionPreferenceState(pref);
    persistHybrid(pref, browserMaxFileMb);
  };

  const setBrowserMaxFileMb = (mb: number) => {
    const clamped = Math.min(50, Math.max(1, Math.round(mb)));
    setBrowserMaxFileMbState(clamped);
    persistHybrid(executionPreference, clamped);
  };

  // Apply theme class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (preferences.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(preferences));
    } catch {
      // ignore
    }
  }, [preferences]);

  // Fetch backend engine health & upload limits
  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => {
        if (data?.engines) setCapabilities(data.engines);
        if (data?.limits) setRuntimeLimits(data.limits);
      })
      .catch(() => {
        // leave defaults if unreachable
      });
  }, []);

  const ensureUserDocs = useCallback(
    async (firebaseUser: User) => {
      if (!firebaseUser.emailVerified) return;
      const uid = sanitizeId(firebaseUser.uid);
      const userPath = `users/${uid}`;
      const userRef = doc(db, 'users', uid);

      try {
        const snap = await getDoc(userRef);
        if (!snap.exists()) {
          await setDoc(userRef, {
            uid,
            displayName: (firebaseUser.displayName || '').slice(0, 120),
            email: (firebaseUser.email || '').slice(0, 254),
            photoURL: (firebaseUser.photoURL || '').slice(0, 1000),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(userRef, {
            displayName: (firebaseUser.displayName || '').slice(0, 120),
            email: (firebaseUser.email || '').slice(0, 254),
            photoURL: (firebaseUser.photoURL || '').slice(0, 1000),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, userPath);
      }

      const prefPath = `users/${uid}/preferences/workspace`;
      const prefRef = doc(db, 'users', uid, 'preferences', 'workspace');
      try {
        const prefSnap = await getDoc(prefRef);
        if (!prefSnap.exists()) {
          await setDoc(prefRef, {
            userId: uid,
            theme: preferences.theme,
            defaultImageFormat: preferences.defaultImageFormat,
            defaultImageQuality: preferences.defaultImageQuality,
            autoDeleteAfterDownload: preferences.autoDeleteAfterDownload,
            retentionMinutes: preferences.retentionMinutes,
            favoriteToolIds: preferences.favoriteToolIds.slice(0, 50),
            recentToolIds: preferences.recentToolIds.slice(0, 20),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, prefPath);
      }
    },
    [preferences],
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthReady(true);
      if (u && u.emailVerified) {
        try {
          await ensureUserDocs(u);
        } catch {
          // Error logged via handleFirestoreError
        }
      }
    });
    return () => unsub();
  }, [ensureUserDocs]);

  useEffect(() => {
    if (!authReady || !user) return;
    const uid = sanitizeId(user.uid);

    const prefPath = `users/${uid}/preferences/workspace`;
    const unsubPrefs = onSnapshot(
      doc(db, 'users', uid, 'preferences', 'workspace'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          setPreferences({
            userId: uid,
            theme: data.theme === 'light' ? 'light' : 'dark',
            defaultImageFormat: data.defaultImageFormat || 'webp',
            defaultImageQuality: Number(data.defaultImageQuality) || 85,
            autoDeleteAfterDownload: Boolean(data.autoDeleteAfterDownload),
            retentionMinutes: Number(data.retentionMinutes) || 60,
            favoriteToolIds: Array.isArray(data.favoriteToolIds) ? data.favoriteToolIds : [],
            recentToolIds: Array.isArray(data.recentToolIds) ? data.recentToolIds : [],
          });
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, prefPath);
      },
    );

    const historyPath = `users/${uid}/history`;
    const historyQuery = query(
      collection(db, 'users', uid, 'history'),
      orderBy('createdAt', 'desc'),
      limit(50),
    );
    const unsubHistory = onSnapshot(
      historyQuery,
      (snap) => {
        const rows: HistoryRecord[] = snap.docs.map((d) => {
          const data = d.data();
          const createdAtMs =
            typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : Date.now();
          return {
            id: d.id,
            userId: data.userId,
            toolId: data.toolId,
            toolName: data.toolName,
            category: data.category,
            sourceFileName: data.sourceFileName,
            sourceFormat: data.sourceFormat,
            outputFormat: data.outputFormat,
            originalSizeBytes: Number(data.originalSizeBytes) || 0,
            outputSizeBytes: Number(data.outputSizeBytes) || 0,
            status: data.status === 'failed' ? 'failed' : 'completed',
            errorMessage: data.errorMessage,
            durationMs: Number(data.durationMs) || 0,
            createdAtMs,
          };
        });
        setHistory(rows);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, historyPath);
      },
    );

    const filesPath = `users/${uid}/files`;
    const filesQuery = query(
      collection(db, 'users', uid, 'files'),
      orderBy('createdAt', 'desc'),
      limit(50),
    );
    const unsubFiles = onSnapshot(
      filesQuery,
      (snap) => {
        const rows: SavedFileRecord[] = snap.docs.map((d) => {
          const data = d.data();
          const createdAtMs =
            typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : Date.now();
          const isLocal = d.id.startsWith('local_');
          return {
            id: d.id,
            userId: data.userId,
            fileName: data.fileName,
            format: data.format,
            mimeType: data.mimeType,
            sizeBytes: Number(data.sizeBytes) || 0,
            toolId: data.toolId,
            category: data.category,
            expiresAtMs: Number(data.expiresAtMs) || 0,
            createdAtMs,
            runtime: isLocal ? 'browser' : 'cloud',
            downloadUrl: isLocal ? undefined : `/api/files/${d.id}/download`,
            previewUrl: isLocal ? undefined : `/api/files/${d.id}/preview`,
          };
        });
        setSavedFiles(rows);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, filesPath);
      },
    );

    return () => {
      unsubPrefs();
      unsubHistory();
      unsubFiles();
    };
  }, [authReady, user]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    }
  };

  const signOutUser = async () => {
    await signOut(auth);
    setHistory([]);
    setSavedFiles([]);
  };

  const updatePreferences = async (partial: Partial<UserPreferences>) => {
    const next: UserPreferences = {
      ...preferences,
      ...partial,
      defaultImageQuality: Math.min(
        100,
        Math.max(1, Number(partial.defaultImageQuality ?? preferences.defaultImageQuality)),
      ),
      retentionMinutes: Math.min(
        1440,
        Math.max(5, Number(partial.retentionMinutes ?? preferences.retentionMinutes)),
      ),
    };
    setPreferences(next);

    if (user && user.emailVerified) {
      const uid = sanitizeId(user.uid);
      const path = `users/${uid}/preferences/workspace`;
      try {
        await updateDoc(doc(db, 'users', uid, 'preferences', 'workspace'), {
          theme: next.theme,
          defaultImageFormat: next.defaultImageFormat,
          defaultImageQuality: next.defaultImageQuality,
          autoDeleteAfterDownload: next.autoDeleteAfterDownload,
          retentionMinutes: next.retentionMinutes,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  };

  const toggleFavorite = async (toolId: string) => {
    const exists = preferences.favoriteToolIds.includes(toolId);
    const updated = exists
      ? preferences.favoriteToolIds.filter((id) => id !== toolId)
      : [toolId, ...preferences.favoriteToolIds].slice(0, 50);

    setPreferences((prev) => ({ ...prev, favoriteToolIds: updated }));

    if (user && user.emailVerified) {
      const uid = sanitizeId(user.uid);
      const path = `users/${uid}/preferences/workspace`;
      try {
        await updateDoc(doc(db, 'users', uid, 'preferences', 'workspace'), {
          favoriteToolIds: updated,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  };

  const recordToolUsed = async (toolId: string) => {
    const updated = [toolId, ...preferences.recentToolIds.filter((id) => id !== toolId)].slice(
      0,
      20,
    );
    setPreferences((prev) => ({ ...prev, recentToolIds: updated }));

    if (user && user.emailVerified) {
      const uid = sanitizeId(user.uid);
      const path = `users/${uid}/preferences/workspace`;
      try {
        await updateDoc(doc(db, 'users', uid, 'preferences', 'workspace'), {
          recentToolIds: updated,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Ignore if preferences doc is initializing
      }
    }
  };

  const addActiveJob = (job: ActiveJobStatus) => {
    setActiveJobs((prev) => [job, ...prev].slice(0, 12));
  };

  const updateActiveJob = (id: string, patch: Partial<ActiveJobStatus>) => {
    setActiveJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  };

  const recordCompletedJob = async (result: ProcessingResultPayload) => {
    // Store local browser blobs in session map so My Files can download/preview them
    const localEntries: Record<string, ProcessedFileArtifact> = {};
    for (const art of result.artifacts) {
      if (art.blob) {
        localEntries[sanitizeId(art.fileId)] = art;
      }
    }
    if (Object.keys(localEntries).length > 0) {
      setLocalArtifactBlobs((prev) => ({ ...prev, ...localEntries }));
    }

    const historyItem: HistoryRecord = {
      id: sanitizeId(result.jobId),
      userId: user ? sanitizeId(user.uid) : 'guest',
      toolId: sanitizeId(result.toolId),
      toolName: result.toolName.slice(0, 120),
      category: result.category,
      sourceFileName: result.sourceFileName.slice(0, 255),
      sourceFormat: result.sourceFormat.slice(0, 16),
      outputFormat: result.outputFormat.slice(0, 16),
      originalSizeBytes: Math.max(0, result.originalSizeBytes),
      outputSizeBytes: Math.max(0, result.outputSizeBytes),
      status: 'completed',
      durationMs: Math.max(0, result.durationMs),
      createdAtMs: Date.now(),
    };

    const newFiles: SavedFileRecord[] = result.artifacts.map((art) => ({
      id: sanitizeId(art.fileId),
      userId: user ? sanitizeId(user.uid) : 'guest',
      fileName: art.fileName.slice(0, 255),
      format: art.format.slice(0, 16),
      mimeType: art.mimeType.slice(0, 128),
      sizeBytes: Math.max(0, art.sizeBytes),
      toolId: sanitizeId(result.toolId),
      category: result.category,
      expiresAtMs: art.expiresAtMs,
      createdAtMs: Date.now(),
      runtime: art.runtime || result.runtime,
      downloadUrl: art.downloadUrl,
      previewUrl: art.previewUrl,
    }));

    if (!user || !user.emailVerified) {
      setHistory((prev) => [historyItem, ...prev].slice(0, 50));
      setSavedFiles((prev) => [...newFiles, ...prev].slice(0, 50));
      return;
    }

    const uid = sanitizeId(user.uid);
    const histPath = `users/${uid}/history/${historyItem.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'history', historyItem.id), {
        id: historyItem.id,
        userId: uid,
        toolId: historyItem.toolId,
        toolName: historyItem.toolName,
        category: historyItem.category,
        sourceFileName: historyItem.sourceFileName,
        sourceFormat: historyItem.sourceFormat,
        outputFormat: historyItem.outputFormat,
        originalSizeBytes: historyItem.originalSizeBytes,
        outputSizeBytes: historyItem.outputSizeBytes,
        status: 'completed',
        durationMs: historyItem.durationMs,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, histPath);
    }

    for (const fileItem of newFiles) {
      const fPath = `users/${uid}/files/${fileItem.id}`;
      try {
        await setDoc(doc(db, 'users', uid, 'files', fileItem.id), {
          id: fileItem.id,
          userId: uid,
          fileName: fileItem.fileName,
          format: fileItem.format,
          mimeType: fileItem.mimeType,
          sizeBytes: fileItem.sizeBytes,
          toolId: fileItem.toolId,
          category: fileItem.category,
          expiresAtMs: fileItem.expiresAtMs,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, fPath);
      }
    }
  };

  const recordFailedJob = async (params: {
    toolId: string;
    fileName: string;
    sourceFormat: string;
    outputFormat: string;
    originalSizeBytes: number;
    errorMessage: string;
    durationMs: number;
  }) => {
    const tool = getToolById(params.toolId);
    if (!tool) return;
    const jobId = `err_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const record: HistoryRecord = {
      id: sanitizeId(jobId),
      userId: user ? sanitizeId(user.uid) : 'guest',
      toolId: sanitizeId(tool.id),
      toolName: tool.name.slice(0, 120),
      category: tool.category,
      sourceFileName: (params.fileName || tool.name).slice(0, 255),
      sourceFormat: (params.sourceFormat || 'unknown').slice(0, 16),
      outputFormat: (params.outputFormat || 'unknown').slice(0, 16),
      originalSizeBytes: Math.max(0, params.originalSizeBytes),
      outputSizeBytes: 0,
      status: 'failed',
      errorMessage: params.errorMessage.slice(0, 500),
      durationMs: Math.max(0, params.durationMs),
      createdAtMs: Date.now(),
    };

    if (!user || !user.emailVerified) {
      setHistory((prev) => [record, ...prev].slice(0, 50));
      return;
    }

    const uid = sanitizeId(user.uid);
    const histPath = `users/${uid}/history/${record.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'history', record.id), {
        id: record.id,
        userId: uid,
        toolId: record.toolId,
        toolName: record.toolName,
        category: record.category,
        sourceFileName: record.sourceFileName,
        sourceFormat: record.sourceFormat,
        outputFormat: record.outputFormat,
        originalSizeBytes: record.originalSizeBytes,
        outputSizeBytes: 0,
        status: 'failed',
        errorMessage: record.errorMessage || 'Processing failed',
        durationMs: record.durationMs,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, histPath);
    }
  };

  const deleteHistoryItem = async (id: string) => {
    if (!user || !user.emailVerified) {
      setHistory((prev) => prev.filter((item) => item.id !== id));
      return;
    }
    const uid = sanitizeId(user.uid);
    const path = `users/${uid}/history/${id}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'history', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  };

  const deleteSavedFile = async (id: string) => {
    if (localArtifactBlobs[id]?.downloadUrl) {
      URL.revokeObjectURL(localArtifactBlobs[id].downloadUrl);
    }
    setLocalArtifactBlobs((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (!id.startsWith('local_')) {
      await fetch(`/api/files/${id}`, { method: 'DELETE' }).catch(() => undefined);
    }
    if (!user || !user.emailVerified) {
      setSavedFiles((prev) => prev.filter((f) => f.id !== id));
      return;
    }
    const uid = sanitizeId(user.uid);
    const path = `users/${uid}/files/${id}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'files', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  };

  const navigateTo = (page: PageId, toolId?: string) => {
    setActivePage(page);
    if (toolId) {
      setSelectedToolId(toolId);
    } else if (
      ['documents', 'images', 'audio', 'ai-voice', 'video', 'ai-enhancement', 'utilities'].includes(
        page,
      )
    ) {
      setSelectedToolId(null);
    }
  };

  return (
    <WorkspaceContext.Provider
      value={{
        user,
        authReady,
        authError,
        signInWithGoogle,
        signOutUser,
        preferences,
        updatePreferences,
        executionPreference,
        setExecutionPreference,
        browserMaxFileMb,
        setBrowserMaxFileMb,
        runtimeLimits,
        toggleFavorite,
        recordToolUsed,
        history,
        savedFiles,
        localArtifactBlobs,
        activeJobs,
        addActiveJob,
        updateActiveJob,
        recordCompletedJob,
        recordFailedJob,
        deleteHistoryItem,
        deleteSavedFile,
        activePage,
        selectedToolId,
        navigateTo,
        searchQuery,
        setSearchQuery,
        capabilities,
        droppedFileSeed,
        setDroppedFileSeed,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used inside WorkspaceProvider.');
  }
  return ctx;
}
