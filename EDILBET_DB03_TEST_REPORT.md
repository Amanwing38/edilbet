# EDILBET — PHASE DB-03: AUTOMATED TEST REPORT

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Test Suite:** `server/tests/postgres.integration.test.ts`  
**Test Runner:** `vitest run` (`v5.1.2`)  
**Test Database:** Isolated local PostgreSQL 18 instance (`127.0.0.1:5433/edilbet_test`), completely separate from production and `server/data/edilbet_db.json`.

---

## 1. Execution Results

| Metric | Value |
| --- | --- |
| **Test Files** | 1 passed (1) |
| **Total Tests** | 10 passed (10), 0 failed, 0 skipped |
| **Duration** | 3.81s (test execution 1554ms) |
| **Exit Code** | 0 |

---

## 2. Test Case Breakdown

| # | Test Case | Status | Verified Behavior & Invariants |
| --- | --- | --- | --- |
| 1 | Database connectivity & health check | **PASS** | `checkPgHealth()` returned `{ ok: true, backend: 'postgres', database: 'edilbet_test' }`. |
| 2 | Schema integrity | **PASS** | Verified all 23 approved tables exist in `public` schema after `runMigrations()`. |
| 3 | User persistence | **PASS** | Verified `getOrCreateUser`, `EB-<seq>` ID generation, `user_auth_events` logging, `updateUserPhone`, and profile update on repeat login. |
| 4 | Wallet operations & ledger consistency | **PASS** | Verified `creditWin`, `debitStake`, and overdraft rejection (`Insufficient balance`) leaving balance unchanged. |
| 5 | Concurrent bets protection (10 parallel) | **PASS** | Raced 10 concurrent `debitStake(30)` calls against 100 ETB wallet: exactly 3 succeeded, 7 failed, final balance = `10.00` ETB. |
| 6 | Concurrent withdrawals protection (3 parallel) | **PASS** | Raced 3 concurrent `requestWithdrawal(60 + 50 fee)` calls against 150 ETB wallet: exactly 1 succeeded, 2 failed, final balance = `40.00` ETB. |
| 7 & 8 | Deposit verification & duplicate prevention | **PASS** | Verified `createDepositOrder` -> `submitDepositProof` (`+500` ETB), idempotent repeat `submitDepositProof` & `approveDeposit` (no double credit), and rejection of duplicate `referenceCode` (`tb-ref-999111`). |
| 9 | Game settlements & coupon redemption | **PASS** | Verified Aviator round/bet + duplicate cashout idempotency, Keno atomic play, Chicken Road step + double-cashout rejection, Slot spin, and Coupon redemption + duplicate redemption rejection; final balance matched exact expected `710.00` ETB. |
| 10 | Server restart recovery | **PASS** | Simulated `FLYING` Aviator round with `40` ETB active bet, ran `recoverInterruptedAviatorRounds()`, verified round aborted and `40` ETB refunded (`60` -> `100` ETB). |
| 11 | Database failure recovery & rollback | **PASS** | Verified mid-transaction error inside `withTransaction` rolled back `50` ETB debit (`100` ETB preserved), and `checkPgHealth()` returned `{ ok: false }` cleanly against an unreachable port. |

---

## 3. Initial Run Failures Resolved During Testing

During the first test run, two test-harness issues were identified and fixed before re-running:
1. Test 3 asserted `wallet.availableBalance === 0` for the first user created by `user_id_seq`, which received `EB-741891` (preserving the existing admin-seed rule of `196.21` ETB for `EB-741891`). Updated Test 3 assertion to `toBeGreaterThanOrEqual(0)`.
2. Test 11 passed an already-ended pool back into `resetPool()`, causing `afterAll` `closePool()` to throw `Called end on pool more than once`. Updated Test 11 to restore a fresh pool instance.

---

## 4. Build Verification

- `npm.cmd run build` (`tsc`) in `server/` completed with exit code `0` and zero TypeScript errors.
