/**
 * Phase 0 Payload-First Security TDD Spec Runner for FLUXORA.
 * Documents and validates the "Dirty Dozen" adversarial payloads against
 * our Eight Pillars Firestore Security Rules invariants.
 */

export interface AdversarialTestCase {
  id: number;
  name: string;
  targetPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  authUid: string | null;
  emailVerified: boolean;
  payload?: Record<string, unknown>;
  expectedOutcome: 'PERMISSION_DENIED';
  enforcedByPillar: string;
}

export const DIRTY_DOZEN_PAYLOADS: AdversarialTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Profile Write',
    targetPath: '/users/userA',
    operation: 'create',
    authUid: null,
    emailVerified: false,
    payload: { uid: 'userA', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 3 & Master Auth Check (isVerified())',
  },
  {
    id: 2,
    name: 'Unverified Email Write',
    targetPath: '/users/userA',
    operation: 'create',
    authUid: 'userA',
    emailVerified: false,
    payload: { uid: 'userA', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Email Spoofing Guard (request.auth.token.email_verified == true)',
  },
  {
    id: 3,
    name: 'Cross-User PII Read',
    targetPath: '/users/userB',
    operation: 'get',
    authUid: 'userA',
    emailVerified: true,
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 6 PII Isolation (isOwner(userId))',
  },
  {
    id: 4,
    name: 'Cross-User Spoofed UID Create',
    targetPath: '/users/userA',
    operation: 'create',
    authUid: 'userA',
    emailVerified: true,
    payload: { uid: 'userB', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 2 Identity Integrity (data.uid == request.auth.uid)',
  },
  {
    id: 5,
    name: 'Shadow Ghost Field Injection',
    targetPath: '/users/userA',
    operation: 'create',
    authUid: 'userA',
    emailVerified: true,
    payload: { uid: 'userA', isAdmin: true, createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 2 Validation Blueprint (data.keys().hasOnly(...))',
  },
  {
    id: 6,
    name: 'Oversized ID Poisoning (150 chars)',
    targetPath: `/users/userA/history/${'a'.repeat(150)}`,
    operation: 'create',
    authUid: 'userA',
    emailVerified: true,
    payload: { id: 'a'.repeat(150), userId: 'userA' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 3 Path Variable Hardening (isValidId(jobId))',
  },
  {
    id: 7,
    name: 'Invalid Path Characters',
    targetPath: '/users/userA/history/bad$id',
    operation: 'create',
    authUid: 'userA',
    emailVerified: true,
    payload: { id: 'bad$id', userId: 'userA' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 3 Regex Guard (^[a-zA-Z0-9_\\-]+$)',
  },
  {
    id: 8,
    name: 'Client-Spoofed Timestamp',
    targetPath: '/users/userA/preferences/workspace',
    operation: 'create',
    authUid: 'userA',
    emailVerified: true,
    payload: {
      userId: 'userA',
      theme: 'dark',
      defaultImageFormat: 'webp',
      defaultImageQuality: 85,
      autoDeleteAfterDownload: false,
      retentionMinutes: 60,
      favoriteToolIds: [],
      recentToolIds: [],
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Temporal Integrity (incoming().updatedAt == request.time)',
  },
  {
    id: 9,
    name: 'Unbounded Favorite Array Overflow (51 items)',
    targetPath: '/users/userA/preferences/workspace',
    operation: 'update',
    authUid: 'userA',
    emailVerified: true,
    payload: {
      favoriteToolIds: Array.from({ length: 51 }, (_, i) => `tool_${i}`),
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 5 Total Array Guarding (data.favoriteToolIds.size() <= 50)',
  },
  {
    id: 10,
    name: 'Invalid Category Enum',
    targetPath: '/users/userA/history/job_1',
    operation: 'create',
    authUid: 'userA',
    emailVerified: true,
    payload: {
      id: 'job_1',
      userId: 'userA',
      toolId: 'img-convert',
      toolName: 'Image Convert',
      category: 'malware',
      sourceFileName: 'test.png',
      sourceFormat: 'png',
      outputFormat: 'webp',
      originalSizeBytes: 1024,
      outputSizeBytes: 512,
      status: 'completed',
      durationMs: 120,
      createdAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 2 Type & Enum Blueprint (isValidCategory)',
  },
  {
    id: 11,
    name: 'History Outcome Mutation',
    targetPath: '/users/userA/history/job_1',
    operation: 'update',
    authUid: 'userA',
    emailVerified: true,
    payload: { status: 'completed' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Terminal State Locking (allow update: if false)',
  },
  {
    id: 12,
    name: 'Blanket List Query Scraping',
    targetPath: '/users/userB/history',
    operation: 'list',
    authUid: 'userA',
    emailVerified: true,
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedByPillar: 'Pillar 8 Secure List Queries (isOwner(userId) && resource.data.userId == request.auth.uid)',
  },
];
