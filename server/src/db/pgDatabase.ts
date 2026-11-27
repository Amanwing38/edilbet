import { PoolClient } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import {
  User,
  Wallet,
  Transaction,
  TransactionType,
  AviatorBet,
  AffiliateProfile,
  Promotion,
  MoneyRainDrop,
} from '../types.js';
import { getPool, withTransaction, checkPgHealth, DbHealthResult } from './pgPool.js';
import { runMigrations } from './migrate.js';

function toNum(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? parseFloat(n.toFixed(2)) : 0;
}

function mapUserRow(row: any): User {
  return {
    id: row.id,
    telegramId: Number(row.telegram_id),
    username: row.username,
    firstName: row.first_name,
    phoneNumber: row.phone_number ?? undefined,
    language: row.language,
    role: row.role === 'operator' ? 'admin' : row.role,
    referredBy: row.referred_by ?? undefined,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapWalletRow(row: any): Wallet {
  return {
    userId: row.user_id,
    currency: 'ETB',
    availableBalance: toNum(row.available_balance),
    bonusBalance: toNum(row.bonus_balance),
    wagerRemaining: toNum(row.wager_remaining),
    totalDeposited: toNum(row.total_deposited),
    totalWithdrawn: toNum(row.total_withdrawn),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapTxRow(row: any): Transaction {
  return {
    id: row.id,
    orderNumber: row.order_number,
    userId: row.user_id,
    username: row.username,
    type: row.type,
    amount: toNum(row.amount),
    fee: toNum(row.fee),
    paymentMethod: row.payment_method,
    senderPhone: row.sender_phone ?? undefined,
    recipientPhone: row.recipient_phone ?? undefined,
    recipientAccount: row.recipient_account ?? undefined,
    accountHolderName: row.account_holder_name ?? undefined,
    referenceCode: row.reference_code ?? undefined,
    status: row.status,
    adminNote: row.admin_note ?? undefined,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : undefined,
    settledAt: row.settled_at ? new Date(row.settled_at).toISOString() : undefined,
  };
}

function genOrderNumber(prefix: string): string {
  const ts = Date.now().toString().slice(-6);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${ts}-${rand}`;
}

export class PgDBService {
  private static isInitialized = false;

  static async init(): Promise<void> {
    if (this.isInitialized) return;
    await runMigrations();
    this.isInitialized = true;
  }

  static async checkHealth(): Promise<DbHealthResult> {
    return checkPgHealth();
  }

  // ---------------------------------------------------------------------------
  // HELPER: Ensure user & wallet exist inside an active transaction
  // ---------------------------------------------------------------------------
  private static async ensureWalletInTx(client: PoolClient, userId: string): Promise<any> {
    let wRes = await client.query('SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE', [userId]);
    if (wRes.rowCount && wRes.rowCount > 0) {
      return wRes.rows[0];
    }

    // Ensure user row exists if caller passed an ID directly (e.g. default fallback EB-741891)
    const uRes = await client.query('SELECT id FROM users WHERE id = $1', [userId]);
    if (!uRes.rowCount || uRes.rowCount === 0) {
      const numericPart = Number(userId.replace(/\D/g, '')) || Math.floor(100000 + Math.random() * 900000);
      const isAdmin = userId === 'EB-741891';
      await client.query(
        `INSERT INTO users (id, telegram_id, username, first_name, language, role)
         VALUES ($1, $2, $3, $4, 'am', $5)
         ON CONFLICT (id) DO NOTHING`,
        [userId, isAdmin ? 8148611275 : numericPart, isAdmin ? 'DriveAddis' : 'Player', isAdmin ? 'DriveAddis' : 'Player', isAdmin ? 'admin' : 'user']
      );
    }

    const isAdmin = userId === 'EB-741891' || userId.includes('8148611275');
    const initialBal = isAdmin ? 196.21 : 0.0;
    await client.query(
      `INSERT INTO wallets (user_id, currency, available_balance, bonus_balance, wager_remaining, total_deposited, total_withdrawn)
       VALUES ($1, 'ETB', $2, 0.00, 0.00, 0.00, 0.00)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, initialBal]
    );

    wRes = await client.query('SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE', [userId]);
    return wRes.rows[0];
  }

  // ---------------------------------------------------------------------------
  // 1. USERS & AUTHENTICATION
  // ---------------------------------------------------------------------------
  static async getUserByTelegramId(telegramId: number): Promise<User | null> {
    const res = await getPool().query('SELECT * FROM users WHERE telegram_id = $1', [telegramId]);
    return res.rowCount ? mapUserRow(res.rows[0]) : null;
  }

  static async getUserById(id: string): Promise<User | null> {
    const res = await getPool().query('SELECT * FROM users WHERE id = $1', [id]);
    return res.rowCount ? mapUserRow(res.rows[0]) : null;
  }

  static async getOrCreateUser(params: {
    telegramId: number;
    username?: string;
    firstName?: string;
    referredBy?: string;
    authSource?: 'TELEGRAM_BOT' | 'TELEGRAM_MINIAPP' | 'ADMIN_API';
  }): Promise<{ user: User; wallet: Wallet; isNew: boolean }> {
    return withTransaction(async (client) => {
      const existing = await client.query('SELECT * FROM users WHERE telegram_id = $1 FOR UPDATE', [params.telegramId]);
      let userRow: any;
      let isNew = false;

      if (!existing.rowCount || existing.rowCount === 0) {
        isNew = true;
        const seqRes = await client.query("SELECT ('EB-' || nextval('user_id_seq')::TEXT) AS id");
        const id = seqRes.rows[0].id;
        const username = params.username || `Player_${params.telegramId.toString().slice(-4)}`;
        const firstName = params.firstName || 'Player';
        const role = params.telegramId === 8148611275 ? 'admin' : 'user';

        // Validate referredBy exists if provided
        let validRef: string | null = null;
        if (params.referredBy) {
          const refRes = await client.query('SELECT id FROM users WHERE id = $1', [params.referredBy]);
          if (refRes.rowCount && refRes.rowCount > 0) {
            validRef = params.referredBy;
          }
        }

        const ins = await client.query(
          `INSERT INTO users (id, telegram_id, username, first_name, language, role, referred_by, last_login_at)
           VALUES ($1, $2, $3, $4, 'am', $5, $6, NOW())
           RETURNING *`,
          [id, params.telegramId, username, firstName, role, validRef]
        );
        userRow = ins.rows[0];
      } else {
        userRow = existing.rows[0];
        const nextUser = params.username && params.username !== userRow.username ? params.username : userRow.username;
        const nextFirst = params.firstName && params.firstName !== userRow.first_name ? params.firstName : userRow.first_name;
        const upd = await client.query(
          `UPDATE users SET username = $1, first_name = $2, last_login_at = NOW(), updated_at = NOW()
           WHERE id = $3 RETURNING *`,
          [nextUser, nextFirst, userRow.id]
        );
        userRow = upd.rows[0];
      }

      await client.query(
        `INSERT INTO user_auth_events (user_id, auth_source) VALUES ($1, $2)`,
        [userRow.id, params.authSource || 'TELEGRAM_MINIAPP']
      );

      const walletRow = await this.ensureWalletInTx(client, userRow.id);
      return { user: mapUserRow(userRow), wallet: mapWalletRow(walletRow), isNew };
    });
  }

  static async updateUserPhone(telegramId: number, phone: string): Promise<User | null> {
    const res = await getPool().query(
      `UPDATE users SET phone_number = $1, updated_at = NOW() WHERE telegram_id = $2 RETURNING *`,
      [phone, telegramId]
    );
    return res.rowCount ? mapUserRow(res.rows[0]) : null;
  }

  static async countUsers(): Promise<number> {
    const res = await getPool().query('SELECT COUNT(*)::INTEGER AS cnt FROM users');
    return res.rows[0].cnt;
  }

  // ---------------------------------------------------------------------------
  // 2. WALLETS & ATOMIC LEDGER
  // ---------------------------------------------------------------------------
  static async getOrCreateWallet(userId: string): Promise<Wallet> {
    return withTransaction(async (client) => {
      const wRow = await this.ensureWalletInTx(client, userId);
      return mapWalletRow(wRow);
    });
  }

  static async debitStakeInTx(
    client: PoolClient,
    userId: string,
    stake: number,
    type: TransactionType,
    meta?: string,
    ref?: { type: string; id: string; idempotencyKey?: string }
  ): Promise<{ wallet: Wallet; transaction: Transaction }> {
    if (stake <= 0 || !Number.isFinite(stake)) {
      throw new Error('Stake must be a positive number.');
    }

    const wRow = await this.ensureWalletInTx(client, userId);
    const balBefore = toNum(wRow.available_balance);
    if (balBefore < stake) {
      throw new Error(`Insufficient balance. Required: ${stake} ETB, Available: ${balBefore} ETB`);
    }

    const upd = await client.query(
      `UPDATE wallets
       SET available_balance = available_balance - $1,
           wager_remaining = GREATEST(0, wager_remaining - $1),
           version = version + 1,
           updated_at = NOW()
       WHERE user_id = $2 AND available_balance >= $1
       RETURNING *`,
      [stake, userId]
    );
    if (!upd.rowCount || upd.rowCount === 0) {
      throw new Error(`Insufficient balance for user ${userId}.`);
    }

    const updatedWallet = upd.rows[0];
    const balAfter = toNum(updatedWallet.available_balance);

    const txRes = await client.query(
      `INSERT INTO transactions (
         id, order_number, user_id, username, type, amount, fee,
         balance_before, balance_after, payment_method, status,
         reference_type, reference_id, idempotency_key, settled_at
       ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, 'WALLET', 'COMPLETED', $9, $10, $11, NOW())
       RETURNING *`,
      [
        uuidv4(),
        genOrderNumber('TX'),
        userId,
        meta || 'Player',
        type,
        -stake,
        balBefore,
        balAfter,
        ref?.type ?? null,
        ref?.id ?? null,
        ref?.idempotencyKey ?? null,
      ]
    );

    return { wallet: mapWalletRow(updatedWallet), transaction: mapTxRow(txRes.rows[0]) };
  }

  static async creditWinInTx(
    client: PoolClient,
    userId: string,
    payout: number,
    type: TransactionType,
    meta?: string,
    ref?: { type: string; id: string; idempotencyKey?: string }
  ): Promise<{ wallet: Wallet; transaction: Transaction }> {
    if (payout < 0 || !Number.isFinite(payout)) {
      throw new Error('Payout must be non-negative.');
    }

    const wRow = await this.ensureWalletInTx(client, userId);
    const balBefore = toNum(wRow.available_balance);

    const upd = await client.query(
      `UPDATE wallets
       SET available_balance = available_balance + $1,
           version = version + 1,
           updated_at = NOW()
       WHERE user_id = $2
       RETURNING *`,
      [payout, userId]
    );

    const updatedWallet = upd.rows[0];
    const balAfter = toNum(updatedWallet.available_balance);

    const txRes = await client.query(
      `INSERT INTO transactions (
         id, order_number, user_id, username, type, amount, fee,
         balance_before, balance_after, payment_method, status,
         reference_type, reference_id, idempotency_key, settled_at
       ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, 'WALLET', 'COMPLETED', $9, $10, $11, NOW())
       RETURNING *`,
      [
        uuidv4(),
        genOrderNumber('WIN'),
        userId,
        meta || 'Player',
        type,
        payout,
        balBefore,
        balAfter,
        ref?.type ?? null,
        ref?.id ?? null,
        ref?.idempotencyKey ?? null,
      ]
    );

    return { wallet: mapWalletRow(updatedWallet), transaction: mapTxRow(txRes.rows[0]) };
  }

  static async debitStake(
    userId: string,
    stake: number,
    type: TransactionType,
    meta?: string,
    ref?: { type: string; id: string; idempotencyKey?: string }
  ): Promise<{ wallet: Wallet; transaction: Transaction }> {
    return withTransaction((client) => this.debitStakeInTx(client, userId, stake, type, meta, ref));
  }

  static async creditWin(
    userId: string,
    payout: number,
    type: TransactionType,
    meta?: string,
    ref?: { type: string; id: string; idempotencyKey?: string }
  ): Promise<{ wallet: Wallet; transaction: Transaction }> {
    return withTransaction((client) => this.creditWinInTx(client, userId, payout, type, meta, ref));
  }

  // ---------------------------------------------------------------------------
  // 3. DEPOSITS & WITHDRAWALS
  // ---------------------------------------------------------------------------
  static async createDepositOrder(params: {
    userId: string;
    username: string;
    amount: number;
    paymentMethod: 'TELEBIRR' | 'CBE_BIRR';
    senderPhone: string;
    recipientPhone?: string;
    recipientAccount?: string;
  }): Promise<Transaction> {
    return withTransaction(async (client) => {
      const wRow = await this.ensureWalletInTx(client, params.userId);
      const bal = toNum(wRow.available_balance);
      const orderNumber = genOrderNumber('ORD');
      const txId = uuidv4();
      const depId = uuidv4();
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

      const txRes = await client.query(
        `INSERT INTO transactions (
           id, order_number, user_id, username, type, amount, fee,
           balance_before, balance_after, payment_method, status, reference_type, reference_id
         ) VALUES ($1, $2, $3, $4, 'DEPOSIT', $5, 0, $6, $6, $7, 'PENDING', 'DEPOSIT', $8)
         RETURNING *`,
        [txId, orderNumber, params.userId, params.username, params.amount, bal, params.paymentMethod, depId]
      );

      await client.query(
        `INSERT INTO deposits (
           id, transaction_id, order_number, user_id, amount, payment_method,
           sender_phone, recipient_phone, recipient_account, status, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', $10)`,
        [
          depId,
          txId,
          orderNumber,
          params.userId,
          params.amount,
          params.paymentMethod,
          params.senderPhone,
          params.recipientPhone ?? null,
          params.recipientAccount ?? null,
          expiresAt,
        ]
      );

      return {
        ...mapTxRow(txRes.rows[0]),
        senderPhone: params.senderPhone,
        recipientPhone: params.recipientPhone,
        recipientAccount: params.recipientAccount,
        expiresAt,
      };
    });
  }

  static async submitDepositProof(orderId: string, referenceCode: string): Promise<{ order: Transaction; wallet: Wallet }> {
    const trimmedCode = referenceCode.trim().toUpperCase();
    if (!trimmedCode || trimmedCode.length < 3) {
      throw new Error('Please provide a valid payment reference code.');
    }
    return withTransaction(async (client) => {
      const depRes = await client.query(
        `SELECT d.*, t.username FROM deposits d
         JOIN transactions t ON t.id = d.transaction_id
         WHERE d.transaction_id = $1 OR d.id = $1
         FOR UPDATE`,
        [orderId]
      );

      if (!depRes.rowCount || depRes.rowCount === 0) {
        throw new Error('Deposit order not found.');
      }

      const dep = depRes.rows[0];
      if (dep.status === 'COMPLETED' || dep.status === 'APPROVED') {
        const wRow = await this.ensureWalletInTx(client, dep.user_id);
        return { order: mapTxRow({ ...dep, id: dep.transaction_id, type: 'DEPOSIT', fee: 0 }), wallet: mapWalletRow(wRow) };
      }

      if (dep.status === 'REJECTED' || dep.status === 'EXPIRED') {
        throw new Error(`Deposit order is already ${dep.status}.`);
      }

      // Duplicate reference check (also enforced by idx_deposits_unique_ref_code)
      const dupRes = await client.query(
        `SELECT id FROM deposits WHERE UPPER(TRIM(reference_code)) = $1 AND id <> $2`,
        [trimmedCode, dep.id]
      );
      if (dupRes.rowCount && dupRes.rowCount > 0) {
        throw new Error('This Transaction ID has already been submitted or approved. Duplicate submissions are not allowed.');
      }

      // Record proof while keeping status PENDING — unverified proofs NEVER credit the wallet
      const note = 'Customer submitted payment proof. Awaiting admin verification.';
      const updDep = await client.query(
        `UPDATE deposits
         SET reference_code = $1, status = 'PENDING', admin_note = $2
         WHERE id = $3
         RETURNING *`,
        [trimmedCode, note, dep.id]
      );

      const updTx = await client.query(
        `UPDATE transactions
         SET status = 'PENDING', admin_note = $1
         WHERE id = $2
         RETURNING *`,
        [note, dep.transaction_id]
      );

      const wRow = await this.ensureWalletInTx(client, dep.user_id);

      return {
        order: {
          ...mapTxRow(updTx.rows[0]),
          senderPhone: updDep.rows[0].sender_phone,
          recipientPhone: updDep.rows[0].recipient_phone ?? undefined,
          recipientAccount: updDep.rows[0].recipient_account ?? undefined,
          referenceCode: updDep.rows[0].reference_code,
        },
        wallet: mapWalletRow(wRow),
      };
    });
  }

  static async approveDeposit(orderId: string, adminUsername: string, adminTelegramId?: number): Promise<{ order: Transaction; wallet: Wallet }> {
    return withTransaction(async (client) => {
      const depRes = await client.query(
        `SELECT d.*, t.username FROM deposits d
         JOIN transactions t ON t.id = d.transaction_id
         WHERE d.transaction_id = $1 OR d.id = $1
         FOR UPDATE`,
        [orderId]
      );
      if (!depRes.rowCount || depRes.rowCount === 0) {
        throw new Error('Deposit order not found.');
      }

      const dep = depRes.rows[0];
      const wRow = await this.ensureWalletInTx(client, dep.user_id);

      if (dep.status === 'APPROVED' || dep.status === 'COMPLETED') {
        return { order: mapTxRow({ ...dep, id: dep.transaction_id, type: 'DEPOSIT', fee: 0 }), wallet: mapWalletRow(wRow) };
      }

      const balBefore = toNum(wRow.available_balance);
      const amount = toNum(dep.amount);

      const updWallet = await client.query(
        `UPDATE wallets
         SET available_balance = available_balance + $1,
             total_deposited = total_deposited + $1,
             version = version + 1,
             updated_at = NOW()
         WHERE user_id = $2
         RETURNING *`,
        [amount, dep.user_id]
      );
      const balAfter = toNum(updWallet.rows[0].available_balance);

      const note = `Approved by admin ${adminUsername} via SMS verification.`;
      const updDep = await client.query(
        `UPDATE deposits SET status = 'APPROVED', admin_note = $1, settled_at = NOW() WHERE id = $2 RETURNING *`,
        [note, dep.id]
      );
      const updTx = await client.query(
        `UPDATE transactions
         SET status = 'APPROVED', balance_before = $1, balance_after = $2,
             admin_note = $3, idempotency_key = $4, settled_at = NOW()
         WHERE id = $5 RETURNING *`,
        [balBefore, balAfter, note, `deposit_credit:${dep.id}`, dep.transaction_id]
      );

      await this.insertAuditLogInTx(client, {
        adminTelegramId,
        adminUsername,
        action: 'APPROVE_DEPOSIT',
        targetType: 'DEPOSIT',
        targetId: dep.id,
        previousState: { status: dep.status },
        newState: { status: 'APPROVED', amount },
      });

      return {
        order: { ...mapTxRow(updTx.rows[0]), referenceCode: updDep.rows[0].reference_code ?? undefined },
        wallet: mapWalletRow(updWallet.rows[0]),
      };
    });
  }

  static async rejectDeposit(orderId: string, reason: string, adminUsername = 'Admin', adminTelegramId?: number): Promise<Transaction> {
    return withTransaction(async (client) => {
      const depRes = await client.query(
        `SELECT * FROM deposits WHERE transaction_id = $1 OR id = $1 FOR UPDATE`,
        [orderId]
      );
      if (!depRes.rowCount || depRes.rowCount === 0) {
        throw new Error('Deposit order not found.');
      }

      const dep = depRes.rows[0];
      const note = reason || 'Deposit rejected: SMS proof did not match platform account.';

      await client.query(
        `UPDATE deposits SET status = 'REJECTED', admin_note = $1, settled_at = NOW() WHERE id = $2`,
        [note, dep.id]
      );
      const updTx = await client.query(
        `UPDATE transactions SET status = 'REJECTED', admin_note = $1, settled_at = NOW() WHERE id = $2 RETURNING *`,
        [note, dep.transaction_id]
      );

      await this.insertAuditLogInTx(client, {
        adminTelegramId,
        adminUsername,
        action: 'REJECT_DEPOSIT',
        targetType: 'DEPOSIT',
        targetId: dep.id,
        previousState: { status: dep.status },
        newState: { status: 'REJECTED' },
        reason: note,
      });

      return mapTxRow(updTx.rows[0]);
    });
  }

  static async requestWithdrawal(params: {
    userId: string;
    username: string;
    amount: number;
    fee: number;
    paymentMethod: 'TELEBIRR' | 'CBE_BIRR';
    phone?: string;
    cbeAccount?: string;
    accountHolderName?: string;
  }): Promise<{ transaction: Transaction; wallet: Wallet; bonusCancelled: boolean }> {
    return withTransaction(async (client) => {
      const wRow = await this.ensureWalletInTx(client, params.userId);
      const balBefore = toNum(wRow.available_balance);
      const totalDebit = parseFloat((params.amount + params.fee).toFixed(2));

      if (balBefore < totalDebit) {
        throw new Error(
          `ቀሪ ሂሳብዎ በቂ አይደለም! ${params.amount} ብር ለማውጣት ከ ${params.fee} ብር የዝውውር ክፍያ ጋር ድምር ${totalDebit} ብር በሂሳብዎ ውስጥ ሊኖር ይገባል። የአሁኑ ቀሪ ሂሳብዎ: ${balBefore.toFixed(2)} ብር ነው።`
        );
      }

      const bonusCancelled = toNum(wRow.bonus_balance) > 0 || toNum(wRow.wager_remaining) > 0;

      const updWallet = await client.query(
        `UPDATE wallets
         SET available_balance = available_balance - $1,
             total_withdrawn = total_withdrawn + $2,
             bonus_balance = 0,
             wager_remaining = 0,
             version = version + 1,
             updated_at = NOW()
         WHERE user_id = $3 AND available_balance >= $1
         RETURNING *`,
        [totalDebit, params.amount, params.userId]
      );

      if (!updWallet.rowCount || updWallet.rowCount === 0) {
        throw new Error('Insufficient balance for withdrawal.');
      }

      const balAfter = toNum(updWallet.rows[0].available_balance);
      const orderNumber = genOrderNumber('WD');
      const txId = uuidv4();
      const wdId = uuidv4();

      const txRes = await client.query(
        `INSERT INTO transactions (
           id, order_number, user_id, username, type, amount, fee,
           balance_before, balance_after, payment_method, status, reference_type, reference_id
         ) VALUES ($1, $2, $3, $4, 'WITHDRAWAL', $5, $6, $7, $8, $9, 'PENDING', 'WITHDRAWAL', $10)
         RETURNING *`,
        [txId, orderNumber, params.userId, params.username, -params.amount, params.fee, balBefore, balAfter, params.paymentMethod, wdId]
      );

      await client.query(
        `INSERT INTO withdrawals (
           id, transaction_id, order_number, user_id, amount, fee, total_deducted,
           payment_method, recipient_phone, recipient_account, account_holder_name, bonus_cancelled, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'PENDING')`,
        [
          wdId,
          txId,
          orderNumber,
          params.userId,
          params.amount,
          params.fee,
          totalDebit,
          params.paymentMethod,
          params.phone ?? null,
          params.cbeAccount ?? null,
          params.accountHolderName ?? null,
          bonusCancelled,
        ]
      );

      return {
        transaction: {
          ...mapTxRow(txRes.rows[0]),
          recipientPhone: params.phone,
          recipientAccount: params.cbeAccount,
          accountHolderName: params.accountHolderName,
        },
        wallet: mapWalletRow(updWallet.rows[0]),
        bonusCancelled,
      };
    });
  }

  static async completeWithdrawal(txId: string, adminUsername: string, adminTelegramId?: number): Promise<Transaction> {
    return withTransaction(async (client) => {
      const wdRes = await client.query(
        `SELECT * FROM withdrawals WHERE transaction_id = $1 OR id = $1 FOR UPDATE`,
        [txId]
      );
      if (!wdRes.rowCount || wdRes.rowCount === 0) {
        throw new Error('Transaction not found.');
      }

      const wd = wdRes.rows[0];
      if (wd.status === 'COMPLETED') {
        const t = await client.query('SELECT * FROM transactions WHERE id = $1', [wd.transaction_id]);
        return mapTxRow(t.rows[0]);
      }

      const note = `Paid & dispatched by admin ${adminUsername}`;
      await client.query(
        `UPDATE withdrawals SET status = 'COMPLETED', admin_note = $1, settled_at = NOW() WHERE id = $2`,
        [note, wd.id]
      );
      const updTx = await client.query(
        `UPDATE transactions SET status = 'COMPLETED', admin_note = $1, settled_at = NOW() WHERE id = $2 RETURNING *`,
        [note, wd.transaction_id]
      );

      await this.insertAuditLogInTx(client, {
        adminTelegramId,
        adminUsername,
        action: 'COMPLETE_WITHDRAWAL',
        targetType: 'WITHDRAWAL',
        targetId: wd.id,
        previousState: { status: wd.status },
        newState: { status: 'COMPLETED' },
      });

      return mapTxRow(updTx.rows[0]);
    });
  }

  static async rejectWithdrawal(txId: string, reason: string, adminUsername = 'Admin', adminTelegramId?: number): Promise<{ transaction: Transaction; wallet: Wallet }> {
    return withTransaction(async (client) => {
      const wdRes = await client.query(
        `SELECT * FROM withdrawals WHERE transaction_id = $1 OR id = $1 FOR UPDATE`,
        [txId]
      );
      if (!wdRes.rowCount || wdRes.rowCount === 0) {
        throw new Error('Transaction not found.');
      }

      const wd = wdRes.rows[0];
      const wRow = await this.ensureWalletInTx(client, wd.user_id);

      if (wd.status === 'REJECTED') {
        const t = await client.query('SELECT * FROM transactions WHERE id = $1', [wd.transaction_id]);
        return { transaction: mapTxRow(t.rows[0]), wallet: mapWalletRow(wRow) };
      }

      const refundTotal = toNum(wd.total_deducted);
      const amount = toNum(wd.amount);
      const note = reason || 'Withdrawal rejected by admin. Funds refunded.';

      const updWallet = await client.query(
        `UPDATE wallets
         SET available_balance = available_balance + $1,
             total_withdrawn = GREATEST(0, total_withdrawn - $2),
             version = version + 1,
             updated_at = NOW()
         WHERE user_id = $3
         RETURNING *`,
        [refundTotal, amount, wd.user_id]
      );

      await client.query(
        `UPDATE withdrawals SET status = 'REJECTED', admin_note = $1, settled_at = NOW() WHERE id = $2`,
        [note, wd.id]
      );
      const updTx = await client.query(
        `UPDATE transactions SET status = 'REJECTED', admin_note = $1, settled_at = NOW() WHERE id = $2 RETURNING *`,
        [note, wd.transaction_id]
      );

      await this.insertAuditLogInTx(client, {
        adminTelegramId,
        adminUsername,
        action: 'REJECT_WITHDRAWAL',
        targetType: 'WITHDRAWAL',
        targetId: wd.id,
        previousState: { status: wd.status },
        newState: { status: 'REJECTED', refunded: refundTotal },
        reason: note,
      });

      return { transaction: mapTxRow(updTx.rows[0]), wallet: mapWalletRow(updWallet.rows[0]) };
    });
  }

  static async getUserTransactions(userId: string): Promise<Transaction[]> {
    const res = await getPool().query(
      `SELECT t.*, d.sender_phone, d.reference_code,
              COALESCE(d.recipient_phone, w.recipient_phone) AS recipient_phone,
              COALESCE(d.recipient_account, w.recipient_account) AS recipient_account,
              w.account_holder_name
       FROM transactions t
       LEFT JOIN deposits d ON d.transaction_id = t.id
       LEFT JOIN withdrawals w ON w.transaction_id = t.id
       WHERE t.user_id = $1
       ORDER BY t.created_at DESC
       LIMIT 100`,
      [userId]
    );
    return res.rows.map(mapTxRow);
  }

  static async getPendingDeposits(): Promise<Transaction[]> {
    const res = await getPool().query(
      `SELECT t.*, d.sender_phone, d.recipient_phone, d.recipient_account, d.reference_code, d.expires_at
       FROM deposits d
       JOIN transactions t ON t.id = d.transaction_id
       WHERE d.status = 'PENDING'
       ORDER BY d.created_at DESC`
    );
    return res.rows.map(mapTxRow);
  }

  static async getPendingWithdrawals(): Promise<Transaction[]> {
    const res = await getPool().query(
      `SELECT t.*, w.recipient_phone, w.recipient_account, w.account_holder_name
       FROM withdrawals w
       JOIN transactions t ON t.id = w.transaction_id
       WHERE w.status = 'PENDING'
       ORDER BY w.created_at DESC`
    );
    return res.rows.map(mapTxRow);
  }

  static async getPlatformStats() {
    const pool = getPool();
    const [uRes, wRes, tRes, recentRes] = await Promise.all([
      pool.query('SELECT COUNT(*)::INTEGER AS cnt FROM users'),
      pool.query(
        `SELECT COUNT(*)::INTEGER AS cnt,
                COALESCE(SUM(total_deposited), 0) AS total_dep,
                COALESCE(SUM(total_withdrawn), 0) AS total_wd,
                COALESCE(SUM(available_balance), 0) AS total_bal
         FROM wallets`
      ),
      pool.query('SELECT COUNT(*)::INTEGER AS cnt FROM transactions'),
      pool.query('SELECT * FROM users ORDER BY created_at DESC LIMIT 10'),
    ]);

    return {
      totalUsers: uRes.rows[0].cnt,
      totalWallets: wRes.rows[0].cnt,
      totalDeposited: toNum(wRes.rows[0].total_dep),
      totalWithdrawn: toNum(wRes.rows[0].total_wd),
      totalBalance: toNum(wRes.rows[0].total_bal),
      totalTransactions: tRes.rows[0].cnt,
      recentUsers: recentRes.rows.map(mapUserRow),
    };
  }

  // ---------------------------------------------------------------------------
  // 4. AVIATOR PERSISTENCE & RESTART RECOVERY
  // ---------------------------------------------------------------------------
  static async recoverInterruptedAviatorRounds(): Promise<{
    abortedRoundId: string | null;
    refundedBetsCount: number;
    lastRoundNumber: number;
    recentHistory: number[];
  }> {
    return withTransaction(async (client) => {
      let abortedRoundId: string | null = null;
      let refundedBetsCount = 0;

      const interrupted = await client.query(
        `SELECT * FROM aviator_rounds WHERE state IN ('BETTING', 'FLYING') ORDER BY round_number DESC FOR UPDATE`
      );

      for (const round of interrupted.rows) {
        abortedRoundId = abortedRoundId || round.id;
        const activeBets = await client.query(
          `SELECT * FROM aviator_bets WHERE round_id = $1 AND status = 'ACTIVE' FOR UPDATE`,
          [round.id]
        );

        for (const bet of activeBets.rows) {
          const { transaction } = await this.creditWinInTx(
            client,
            bet.user_id,
            toNum(bet.stake),
            'AVIATOR_REFUND',
            `Aviator Restart Refund (Round #${round.round_number})`,
            { type: 'AVIATOR_BET', id: bet.id, idempotencyKey: `aviator_refund:${bet.id}` }
          );

          await client.query(
            `UPDATE aviator_bets SET status = 'REFUNDED', settle_tx_id = $1, settled_at = NOW() WHERE id = $2`,
            [transaction.id, bet.id]
          );
          refundedBetsCount++;
        }

        await client.query(`UPDATE aviator_rounds SET state = 'ABORTED', crashed_at = NOW() WHERE id = $1`, [round.id]);
      }

      const maxRes = await client.query(`SELECT COALESCE(MAX(round_number), 1042)::INTEGER AS max_rn FROM aviator_rounds`);
      const lastRoundNumber = maxRes.rows[0].max_rn;

      const histRes = await client.query(
        `SELECT crash_multiplier FROM aviator_rounds WHERE state = 'CRASHED' ORDER BY round_number DESC LIMIT 20`
      );
      const recentHistory = histRes.rows.map((r) => toNum(r.crash_multiplier));

      return { abortedRoundId, refundedBetsCount, lastRoundNumber, recentHistory };
    });
  }

  static async createAviatorRound(params: {
    serverSeed: string;
    serverSeedHash: string;
    clientSeed: string;
    crashMultiplier: number;
  }): Promise<{ id: string; roundNumber: number }> {
    const res = await getPool().query(
      `INSERT INTO aviator_rounds (server_seed, server_seed_hash, client_seed, crash_multiplier, state)
       VALUES ($1, $2, $3, $4, 'BETTING')
       RETURNING id, round_number`,
      [params.serverSeed, params.serverSeedHash, params.clientSeed, params.crashMultiplier]
    );
    return { id: res.rows[0].id, roundNumber: res.rows[0].round_number };
  }

  static async updateAviatorRoundState(roundId: string, state: 'FLYING' | 'CRASHED', flightDurationMs = 0): Promise<void> {
    if (state === 'CRASHED') {
      await getPool().query(
        `UPDATE aviator_rounds SET state = 'CRASHED', flight_duration_ms = $1, crashed_at = NOW() WHERE id = $2`,
        [flightDurationMs, roundId]
      );
    } else {
      await getPool().query(`UPDATE aviator_rounds SET state = 'FLYING' WHERE id = $1`, [roundId]);
    }
  }

  static async placeAviatorBet(params: {
    roundId: string;
    roundNumber: number;
    userId: string;
    username: string;
    stake: number;
    autoCashout?: number;
    slot?: number;
  }): Promise<AviatorBet> {
    return withTransaction(async (client) => {
      const betId = uuidv4();
      const { transaction } = await this.debitStakeInTx(
        client,
        params.userId,
        params.stake,
        'AVIATOR_BET',
        `Aviator Round #${params.roundNumber}`,
        { type: 'AVIATOR_BET', id: betId, idempotencyKey: `aviator_bet:${betId}` }
      );

      await client.query(
        `INSERT INTO aviator_bets (id, round_id, user_id, slot, stake, auto_cashout, status, bet_tx_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7)`,
        [betId, params.roundId, params.userId, params.slot || 1, params.stake, params.autoCashout ?? null, transaction.id]
      );

      return {
        id: betId,
        roundId: params.roundId,
        userId: params.userId,
        username: params.username,
        avatarLetter: (params.username || 'P').charAt(0).toUpperCase(),
        stake: params.stake,
        autoCashout: params.autoCashout,
        payout: 0,
        isWon: false,
        cashedOut: false,
      };
    });
  }

  static async cancelAviatorBet(betId: string, userId?: string): Promise<AviatorBet> {
    return withTransaction(async (client) => {
      const bRes = await client.query(
        `SELECT b.*, u.username FROM aviator_bets b
         JOIN users u ON u.id = b.user_id
         WHERE b.id = $1 FOR UPDATE`,
        [betId]
      );
      if (!bRes.rowCount || bRes.rowCount === 0) {
        throw new Error('Bet not found to cancel.');
      }
      const bet = bRes.rows[0];
      if (userId && bet.user_id !== userId) {
        throw new Error('Unauthorized bet cancellation.');
      }
      if (bet.status !== 'ACTIVE') {
        throw new Error('Bet cannot be cancelled.');
      }

      const { transaction } = await this.creditWinInTx(
        client,
        bet.user_id,
        toNum(bet.stake),
        'AVIATOR_REFUND',
        'Aviator Bet Cancelled Refund',
        { type: 'AVIATOR_BET', id: bet.id, idempotencyKey: `aviator_cancel:${bet.id}` }
      );

      await client.query(
        `UPDATE aviator_bets SET status = 'CANCELLED', settle_tx_id = $1, settled_at = NOW() WHERE id = $2`,
        [transaction.id, bet.id]
      );

      return {
        id: bet.id,
        roundId: bet.round_id,
        userId: bet.user_id,
        username: bet.username,
        avatarLetter: (bet.username || 'P').charAt(0).toUpperCase(),
        stake: toNum(bet.stake),
        autoCashout: bet.auto_cashout ? toNum(bet.auto_cashout) : undefined,
        payout: 0,
        isWon: false,
        cashedOut: false,
      };
    });
  }

  static async cashoutAviatorBet(betId: string, effectiveMult: number): Promise<{ betId: string; payout: number; alreadySettled: boolean }> {
    return withTransaction(async (client) => {
      const bRes = await client.query(`SELECT * FROM aviator_bets WHERE id = $1 FOR UPDATE`, [betId]);
      if (!bRes.rowCount || bRes.rowCount === 0) {
        throw new Error('Bet not found.');
      }
      const bet = bRes.rows[0];
      if (bet.status !== 'ACTIVE') {
        return { betId: bet.id, payout: toNum(bet.payout), alreadySettled: true };
      }

      const payout = parseFloat((toNum(bet.stake) * effectiveMult).toFixed(2));
      const { transaction } = await this.creditWinInTx(
        client,
        bet.user_id,
        payout,
        'AVIATOR_WIN',
        `Aviator Cashout @ ${effectiveMult}x`,
        { type: 'AVIATOR_WIN', id: bet.id, idempotencyKey: `aviator_win:${bet.id}` }
      );

      await client.query(
        `UPDATE aviator_bets
         SET status = 'CASHED_OUT', cashed_out_at = $1, payout = $2, settle_tx_id = $3, settled_at = NOW()
         WHERE id = $4`,
        [effectiveMult, payout, transaction.id, bet.id]
      );

      return { betId: bet.id, payout, alreadySettled: false };
    });
  }

  static async markAviatorRoundLostBets(roundId: string): Promise<void> {
    await getPool().query(
      `UPDATE aviator_bets SET status = 'LOST', settled_at = NOW() WHERE round_id = $1 AND status = 'ACTIVE'`,
      [roundId]
    );
  }

  // ---------------------------------------------------------------------------
  // 5. KENO, 6. CHICKEN ROAD, 7. SLOT PERSISTENCE
  // ---------------------------------------------------------------------------
  static async playKenoAtomic(params: {
    userId: string;
    pickedNumbers: number[];
    drawnNumbers: number[];
    matchedNumbers: number[];
    matchedCount: number;
    multiplier: number;
    stake: number;
    payout: number;
    serverSeed: string;
    serverSeedHash: string;
    clientSeed: string;
  }): Promise<{ gameId: string; wallet: Wallet }> {
    return withTransaction(async (client) => {
      const gameId = uuidv4();
      const betRes = await this.debitStakeInTx(
        client,
        params.userId,
        params.stake,
        'KENO_BET',
        `Keno Play (${params.pickedNumbers.length} numbers)`,
        { type: 'KENO_BET', id: gameId, idempotencyKey: `keno_bet:${gameId}` }
      );

      let finalWallet = betRes.wallet;
      let winTxId: string | null = null;

      if (params.payout > 0) {
        const winRes = await this.creditWinInTx(
          client,
          params.userId,
          params.payout,
          'KENO_WIN',
          `Keno Win (${params.matchedCount} hits)`,
          { type: 'KENO_WIN', id: gameId, idempotencyKey: `keno_win:${gameId}` }
        );
        finalWallet = winRes.wallet;
        winTxId = winRes.transaction.id;
      }

      await client.query(
        `INSERT INTO keno_games (
           id, user_id, stake, picked_numbers, drawn_numbers, matched_numbers,
           matched_count, multiplier, payout, server_seed, server_seed_hash, client_seed, bet_tx_id, win_tx_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          gameId,
          params.userId,
          params.stake,
          params.pickedNumbers,
          params.drawnNumbers,
          params.matchedNumbers,
          params.matchedCount,
          params.multiplier,
          params.payout,
          params.serverSeed,
          params.serverSeedHash,
          params.clientSeed,
          betRes.transaction.id,
          winTxId,
        ]
      );

      return { gameId, wallet: finalWallet };
    });
  }

  static async startChickenRoadAtomic(params: {
    userId: string;
    difficulty: 'low' | 'medium' | 'high';
    stake: number;
  }): Promise<{ gameId: string; wallet: Wallet }> {
    return withTransaction(async (client) => {
      const gameId = uuidv4();
      const { wallet, transaction } = await this.debitStakeInTx(
        client,
        params.userId,
        params.stake,
        'CHICKEN_BET',
        `Chicken Road (${params.difficulty})`,
        { type: 'CHICKEN_BET', id: gameId, idempotencyKey: `chicken_bet:${gameId}` }
      );

      await client.query(
        `INSERT INTO chicken_road_games (id, user_id, difficulty, stake, current_step, current_multiplier, status, bet_tx_id)
         VALUES ($1, $2, $3, $4, 0, 1.00, 'ACTIVE', $5)`,
        [gameId, params.userId, params.difficulty, params.stake, transaction.id]
      );

      return { gameId, wallet };
    });
  }

  static async stepChickenRoadAtomic(params: {
    gameId?: string;
    userId: string;
    stepIndex: number;
    survives: boolean;
    nextMultiplier: number;
  }): Promise<{ gameId: string; status: 'ACTIVE' | 'CRASHED' }> {
    return withTransaction(async (client) => {
      const gRes = params.gameId
        ? await client.query(`SELECT * FROM chicken_road_games WHERE id = $1 AND user_id = $2 FOR UPDATE`, [params.gameId, params.userId])
        : await client.query(
            `SELECT * FROM chicken_road_games WHERE user_id = $1 AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
            [params.userId]
          );

      if (!gRes.rowCount || gRes.rowCount === 0) {
        throw new Error('No active Chicken Road game found.');
      }
      const game = gRes.rows[0];
      if (game.status !== 'ACTIVE') {
        throw new Error(`Chicken Road game is already ${game.status}.`);
      }

      const nextStatus = params.survives ? 'ACTIVE' : 'CRASHED';
      const stepEntry = JSON.stringify([{ step: params.stepIndex, survives: params.survives, multiplier: params.nextMultiplier }]);

      await client.query(
        `UPDATE chicken_road_games
         SET current_step = $1,
             current_multiplier = $2,
             status = $3,
             step_history = step_history || $4::jsonb,
             settled_at = CASE WHEN $3 = 'CRASHED' THEN NOW() ELSE NULL END
         WHERE id = $5`,
        [params.stepIndex, params.survives ? params.nextMultiplier : game.current_multiplier, nextStatus, stepEntry, game.id]
      );

      return { gameId: game.id, status: nextStatus };
    });
  }

  static async cashoutChickenRoadAtomic(params: {
    gameId?: string;
    userId: string;
    fallbackMultiplier?: number;
  }): Promise<{ gameId: string; payout: number; wallet: Wallet }> {
    return withTransaction(async (client) => {
      const gRes = params.gameId
        ? await client.query(`SELECT * FROM chicken_road_games WHERE id = $1 AND user_id = $2 FOR UPDATE`, [params.gameId, params.userId])
        : await client.query(
            `SELECT * FROM chicken_road_games WHERE user_id = $1 AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
            [params.userId]
          );

      if (!gRes.rowCount || gRes.rowCount === 0) {
        throw new Error('No active Chicken Road game found to cash out.');
      }

      const game = gRes.rows[0];
      if (game.status !== 'ACTIVE') {
        throw new Error(`Cannot cash out: game already ${game.status}.`);
      }

      // Use authoritative server-stored multiplier (never trust higher client multiplier)
      const authoritativeMult = toNum(game.current_multiplier);
      const mult = params.fallbackMultiplier ? Math.min(authoritativeMult, params.fallbackMultiplier) : authoritativeMult;
      const payout = parseFloat((toNum(game.stake) * mult).toFixed(2));

      const { wallet, transaction } = await this.creditWinInTx(
        client,
        params.userId,
        payout,
        'CHICKEN_WIN',
        `Chicken Road Cashout @ ${mult}x`,
        { type: 'CHICKEN_WIN', id: game.id, idempotencyKey: `chicken_win:${game.id}` }
      );

      await client.query(
        `UPDATE chicken_road_games SET status = 'CASHED_OUT', payout = $1, win_tx_id = $2, settled_at = NOW() WHERE id = $3`,
        [payout, transaction.id, game.id]
      );

      return { gameId: game.id, payout, wallet };
    });
  }

  static async spinSlotAtomic(params: {
    userId: string;
    gameId: string;
    stake: number;
    reels: [string, string, string];
    multiplier: number;
    payout: number;
  }): Promise<{ spinId: string; wallet: Wallet }> {
    return withTransaction(async (client) => {
      const spinId = uuidv4();
      const betRes = await this.debitStakeInTx(
        client,
        params.userId,
        params.stake,
        'SLOT_BET',
        `${params.gameId} Spin`,
        { type: 'SLOT_BET', id: spinId, idempotencyKey: `slot_bet:${spinId}` }
      );

      let finalWallet = betRes.wallet;
      let winTxId: string | null = null;

      if (params.payout > 0) {
        const winRes = await this.creditWinInTx(
          client,
          params.userId,
          params.payout,
          'SLOT_WIN',
          `${params.gameId} Win`,
          { type: 'SLOT_WIN', id: spinId, idempotencyKey: `slot_win:${spinId}` }
        );
        finalWallet = winRes.wallet;
        winTxId = winRes.transaction.id;
      }

      await client.query(
        `INSERT INTO slot_spins (id, user_id, game_id, stake, reels, multiplier, payout, bet_tx_id, win_tx_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [spinId, params.userId, params.gameId, params.stake, params.reels, params.multiplier, params.payout, betRes.transaction.id, winTxId]
      );

      return { spinId, wallet: finalWallet };
    });
  }

  // ---------------------------------------------------------------------------
  // 8. AFFILIATES & COMMISSIONS
  // ---------------------------------------------------------------------------
  static async getOrCreateAffiliateProfile(userId: string): Promise<AffiliateProfile> {
    return withTransaction(async (client) => {
      await this.ensureWalletInTx(client, userId);

      let res = await client.query(`SELECT * FROM affiliate_profiles WHERE user_id = $1`, [userId]);
      if (!res.rowCount || res.rowCount === 0) {
        const code = `AFF-${Math.floor(100000 + Math.random() * 900000)}`;
        res = await client.query(
          `INSERT INTO affiliate_profiles (user_id, affiliate_code, telebirr_payout_number)
           VALUES ($1, $2, '0938749239')
           ON CONFLICT (user_id) DO NOTHING
           RETURNING *`,
          [userId, code]
        );
        if (!res.rowCount || res.rowCount === 0) {
          res = await client.query(`SELECT * FROM affiliate_profiles WHERE user_id = $1`, [userId]);
        }
      }

      const row = res.rows[0];
      const refsRes = await client.query(
        `SELECT r.referred_user_id, r.joined_at, u.username, COALESCE(w.total_deposited, 0) AS total_deposited
         FROM affiliate_referrals r
         JOIN users u ON u.id = r.referred_user_id
         LEFT JOIN wallets w ON w.user_id = r.referred_user_id
         WHERE r.affiliate_user_id = $1
         ORDER BY r.joined_at DESC`,
        [userId]
      );

      const referredPlayers = refsRes.rows.map((r) => ({
        userId: r.referred_user_id,
        username: r.username,
        joinedAt: new Date(r.joined_at).toLocaleDateString('en-US'),
        totalDeposited: toNum(r.total_deposited),
        activeThisWeek: true,
      }));

      return {
        id: row.id,
        userId: row.user_id,
        affiliateCode: row.affiliate_code,
        revSharePercentage: toNum(row.rev_share_percentage),
        totalEarnings: toNum(row.total_earnings),
        availableBalance: toNum(row.available_balance),
        onHoldBalance: toNum(row.on_hold_balance),
        telebirrPayoutNumber: row.telebirr_payout_number || '',
        referredPlayers,
        activePlayersCount: referredPlayers.length,
        minPayoutThreshold: toNum(row.min_payout_threshold),
        minActivePlayersRequired: Number(row.min_active_players_required),
      };
    });
  }

  static async updateAffiliatePayoutNumber(userId: string, phoneNumber: string): Promise<AffiliateProfile> {
    const res = await getPool().query(
      `UPDATE affiliate_profiles SET telebirr_payout_number = $1, updated_at = NOW() WHERE user_id = $2 RETURNING *`,
      [phoneNumber.trim(), userId]
    );
    if (!res.rowCount || res.rowCount === 0) {
      throw new Error('Affiliate profile not found.');
    }
    return this.getOrCreateAffiliateProfile(userId);
  }

  static async requestAffiliatePayout(userId: string): Promise<{ amount: number; message: string }> {
    return withTransaction(async (client) => {
      const pRes = await client.query(`SELECT * FROM affiliate_profiles WHERE user_id = $1 FOR UPDATE`, [userId]);
      if (!pRes.rowCount || pRes.rowCount === 0) {
        throw new Error('Affiliate profile not found.');
      }
      const p = pRes.rows[0];
      const avail = toNum(p.available_balance);
      const minThreshold = toNum(p.min_payout_threshold);

      if (avail < minThreshold) {
        throw new Error(`Minimum payout threshold is ${minThreshold} ETB. Your available balance is ${avail} ETB.`);
      }

      const refCnt = await client.query(
        `SELECT COUNT(*)::INTEGER AS cnt FROM affiliate_referrals WHERE affiliate_user_id = $1`,
        [userId]
      );
      const activeCount = refCnt.rows[0].cnt;
      if (activeCount < Number(p.min_active_players_required)) {
        throw new Error(
          `You must maintain at least ${p.min_active_players_required} active players in the current payout cycle. Currently: ${activeCount}`
        );
      }

      const payoutId = uuidv4();
      await client.query(
        `UPDATE affiliate_profiles SET available_balance = 0, updated_at = NOW() WHERE user_id = $1`,
        [userId]
      );
      await client.query(
        `INSERT INTO affiliate_payouts (id, affiliate_user_id, amount, telebirr_number, status)
         VALUES ($1, $2, $3, $4, 'PENDING')`,
        [payoutId, userId, avail, p.telebirr_payout_number || '0938749239']
      );

      return {
        amount: avail,
        message: `Affiliate payout request of ${avail} ETB successfully submitted for Telebirr number ${p.telebirr_payout_number}.`,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 9. PROMOTIONS, COUPONS & MONEY RAIN
  // ---------------------------------------------------------------------------
  static async getPromotions(): Promise<Promotion[]> {
    const res = await getPool().query(`SELECT * FROM promotions ORDER BY id ASC`);
    return res.rows.map((r) => ({
      id: r.id,
      title: r.title,
      subtitle: r.subtitle,
      type: r.type,
      badgeText: r.badge_text,
      status: r.status,
      minDeposit: r.min_deposit ? toNum(r.min_deposit) : undefined,
      bonusPercent: r.bonus_percent ? toNum(r.bonus_percent) : undefined,
      bonusAmount: r.bonus_amount ? toNum(r.bonus_amount) : undefined,
      timeWindow: r.time_window ?? undefined,
      expiryDate: r.expiry_date,
      actionText: r.action_text,
    }));
  }

  static async redeemCouponAtomic(userId: string, code: string): Promise<{ amount: number; message: string; wallet: Wallet }> {
    const upper = code.trim().toUpperCase();
    return withTransaction(async (client) => {
      const cRes = await client.query(`SELECT * FROM coupons WHERE code = $1 AND is_active = TRUE FOR UPDATE`, [upper]);
      if (!cRes.rowCount || cRes.rowCount === 0) {
        throw new Error('Invalid coupon code. Please check and try again.');
      }
      const coupon = cRes.rows[0];
      if (coupon.used_count >= coupon.max_uses) {
        throw new Error('This coupon has reached its maximum redemptions.');
      }

      const dup = await client.query(
        `SELECT id FROM coupon_redemptions WHERE coupon_code = $1 AND user_id = $2`,
        [upper, userId]
      );
      if (dup.rowCount && dup.rowCount > 0) {
        throw new Error('You have already redeemed this coupon code.');
      }

      const amount = toNum(coupon.amount);
      const redemptionId = uuidv4();
      const { wallet, transaction } = await this.creditWinInTx(
        client,
        userId,
        amount,
        'BONUS',
        `Coupon ${upper}`,
        { type: 'COUPON', id: redemptionId, idempotencyKey: `coupon:${upper}:${userId}` }
      );

      await client.query(`UPDATE coupons SET used_count = used_count + 1 WHERE code = $1`, [upper]);
      await client.query(
        `INSERT INTO coupon_redemptions (id, coupon_code, user_id, amount, tx_id) VALUES ($1, $2, $3, $4, $5)`,
        [redemptionId, upper, userId, amount, transaction.id]
      );

      return {
        amount,
        message: `Coupon successfully redeemed! ${amount} ETB added to your wallet.`,
        wallet,
      };
    });
  }

  static async getLatestMoneyRain(): Promise<MoneyRainDrop | null> {
    const dropRes = await getPool().query(`SELECT * FROM money_rain_drops ORDER BY created_at DESC LIMIT 1`);
    if (!dropRes.rowCount || dropRes.rowCount === 0) return null;
    const drop = dropRes.rows[0];

    const winRes = await getPool().query(`SELECT username, masked_phone, amount FROM money_rain_winners WHERE drop_id = $1`, [drop.id]);
    return {
      id: drop.id,
      totalAmount: toNum(drop.total_amount),
      recipientsCount: Number(drop.recipients_count),
      amountPerWinner: toNum(drop.amount_per_winner),
      winners: winRes.rows.map((w) => ({
        username: w.username,
        maskedPhone: w.masked_phone,
        amount: toNum(w.amount),
      })),
      timestamp: new Date(drop.created_at).toISOString(),
    };
  }

  static async saveMoneyRainDrop(drop: MoneyRainDrop): Promise<MoneyRainDrop> {
    return withTransaction(async (client) => {
      await client.query(
        `INSERT INTO money_rain_drops (id, total_amount, recipients_count, amount_per_winner, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [drop.id, drop.totalAmount, drop.recipientsCount, drop.amountPerWinner, drop.timestamp]
      );

      for (const w of drop.winners) {
        await client.query(
          `INSERT INTO money_rain_winners (drop_id, username, masked_phone, amount) VALUES ($1, $2, $3, $4)`,
          [drop.id, w.username, w.maskedPhone, w.amount]
        );
      }

      return drop;
    });
  }

  // ---------------------------------------------------------------------------
  // 10. ADMINISTRATIVE AUDIT LOGS
  // ---------------------------------------------------------------------------
  private static async insertAuditLogInTx(
    client: PoolClient,
    entry: {
      adminUserId?: string;
      adminTelegramId?: number;
      adminUsername: string;
      action: string;
      targetType: string;
      targetId: string;
      previousState?: any;
      newState?: any;
      reason?: string;
    }
  ): Promise<void> {
    await client.query(
      `INSERT INTO admin_audit_logs (
         admin_user_id, admin_telegram_id, admin_username, action,
         target_type, target_id, previous_state, new_state, reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
      [
        entry.adminUserId ?? null,
        entry.adminTelegramId ?? null,
        entry.adminUsername,
        entry.action,
        entry.targetType,
        entry.targetId,
        entry.previousState ? JSON.stringify(entry.previousState) : null,
        entry.newState ? JSON.stringify(entry.newState) : null,
        entry.reason ?? null,
      ]
    );
  }

  static async logAdminAction(entry: {
    adminUserId?: string;
    adminTelegramId?: number;
    adminUsername: string;
    action: string;
    targetType: string;
    targetId: string;
    previousState?: any;
    newState?: any;
    reason?: string;
  }): Promise<void> {
    await withTransaction((client) => this.insertAuditLogInTx(client, entry));
  }
}
