# StateSync Web — Firestore Security Specification

## 1. Data Invariants
1. Every document under `/users/{userId}` (profile, workspaces, activities, session pointer) belongs exclusively to the authenticated user whose `request.auth.uid == userId`.
2. Path IDs (`userId`, `workspaceId`, `activityId`) must be valid alphanumeric/underscore/hyphen identifiers (`<= 128` chars) and match the document's `id` / `userId` / `uid` fields.
3. All writes must conform to exact key allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update) to prevent shadow/ghost fields.
4. `createdAt` and `userId` / `uid` are immutable after creation; `createdAt` and `updatedAt` / `timestamp` must equal `request.time`.
5. String lengths and task arrays (`tasks.size() <= 100`) are strictly bounded to prevent resource exhaustion.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/users/uid_a/workspaces/ws_1`
2. Cross-user read of `/users/uid_b/workspaces/ws_1` while signed in as `uid_a`
3. Cross-user write (`create`) under `/users/uid_b/workspaces/ws_evil` by `uid_a`
4. Identity spoofing: creating `/users/uid_a/workspaces/ws_1` with `userId: "uid_b"`
5. Shadow field injection on create: `{ ..., isAdmin: true }`
6. Shadow field injection on update: `{ ..., role: "superuser" }`
7. Oversized path ID (`workspaceId` > 128 chars or containing spaces/slashes)
8. Oversized title (`title.size() > 200`) or empty title (`title.size() == 0`)
9. Invalid workflow stage (`stage: "Archived"` instead of `Planning | In Progress | Completed`)
10. Client-forged timestamp (`updatedAt` != `request.time`)
11. Mutating immutable `createdAt` or `userId` during workspace update
12. Unbounded or malformed `tasks` array (> 100 items or non-map first element)
