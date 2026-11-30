# FLUXORA — Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Identity Isolation**: All user profiles (`/users/{userId}`), preferences (`/users/{userId}/preferences/{prefId}`), processing history (`/users/{userId}/history/{jobId}`), and file metadata (`/users/{userId}/files/{fileId}`) may only be accessed by the authenticated, email-verified user whose `request.auth.uid == userId`.
2. **Master Gate Parent Synchronization**: Sub-collections (`preferences`, `history`, `files`) verify that the parent `/users/{userId}` document exists and its `uid` matches `request.auth.uid` on single-document reads/writes.
3. **Immutable Ownership & Temporal Integrity**: `uid`, `userId`, and `createdAt` cannot be modified after creation. All `createdAt` and `updatedAt` timestamps must equal `request.time`.
4. **Terminal History Immutability**: `ProcessingHistoryItem` records are created in a terminal state (`completed` or `failed`) and cannot be mutated afterward (`allow update: if false`).
5. **Bounded Strings & Arrays**: All strings have explicit `.size()` ceilings matching `firebase-blueprint.json`; `favoriteToolIds` is capped at 50 items and `recentToolIds` at 20 items.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Unauthenticated Profile Write**: `{ "uid": "userA", "createdAt": "<now>", "updatedAt": "<now>" }` with `auth == null` -> DENIED.
2. **Unverified Email Write**: Same payload with `auth.token.email_verified == false` -> DENIED.
3. **Cross-User PII Read**: `get(/users/userB)` signed in as `userA` -> DENIED.
4. **Cross-User Spoofed UID Create**: `create /users/userA` with `{ "uid": "userB", ... }` -> DENIED.
5. **Shadow Ghost Field Injection**: `create /users/userA` with extra `"isAdmin": true` -> DENIED.
6. **Oversized ID Poisoning**: `create /users/userA/history/<150_char_id>` -> DENIED.
7. **Invalid Path Characters**: `create /users/userA/history/bad$id` -> DENIED.
8. **Client-Spoofed Timestamp**: `create /users/userA/preferences/workspace` with `updatedAt` in the past -> DENIED.
9. **Unbounded Favorite Array Overflow**: `update /users/userA/preferences/workspace` with 51 `favoriteToolIds` -> DENIED.
10. **Invalid Category Enum**: `create /users/userA/history/job1` with `"category": "malware"` -> DENIED.
11. **History Outcome Mutation**: `update /users/userA/history/job1` changing `"status": "failed"` to `"completed"` -> DENIED.
12. **Blanket List Query Scraping**: `list /users` or `list /users/userB/history` as `userA` -> DENIED.
