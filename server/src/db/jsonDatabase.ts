import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { User, Wallet, Transaction, TransactionType } from '../types.js';
import { DbHealthResult } from './pgPool.js';

interface DatabaseSchema {
  users: Record<string, User>;
  usersByTelegramId: Record<number, string>;
  wallets: Record<string, Wallet>;
  transactions: Record<string, Transaction>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'edilbet_db.json');
const TMP_FILE = path.join(DATA_DIR, 'edilbet_db.json.tmp');

/**
 * Legacy JSON-backed persistence preserved intact for safe rollback (DB_BACKEND=json).
 */
export class JsonDBService {
  private static users: Map<string, User> = new Map();
  private static usersByTelegramId: Map<number, string> = new Map();
  private static wallets: Map<string, Wallet> = new Map();
  private static transactions: Map<string, Transaction> = new Map();
  private static isInitialized = false;

  static init(): void {
    if (this.isInitialized) return;

    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    console.log(`📦 Loading persistent database from: ${DB_FILE}`);
    if (fs.existsSync(DB_FILE)) {
      try {
        const raw = fs.readFileSync(DB_FILE, 'utf-8');
        const data: DatabaseSchema = JSON.parse(raw);

        if (data.users) {
          for (const [id, user] of Object.entries(data.users)) {
            this.users.set(id, user);
            if (user.telegramId) {
              this.usersByTelegramId.set(user.telegramId, id);
            }
          }
        }
        if (data.wallets) {
          for (const [id, wallet] of Object.entries(data.wallets)) {
            this.wallets.set(id, wallet);
          }
        }
        if (data.transactions) {
          for (const [id, tx] of Object.entries(data.transactions)) {
            this.transactions.set(id, tx);
          }
        }
        console.log(`✅ Loaded ${this.users.size} users, ${this.wallets.size} wallets, and ${this.transactions.size} transactions.`);
      } catch (err: any) {
        console.error('⚠️ Could not parse existing database file. Starting fresh:', err.message);
      }
    } else {
      console.log('🌱 No existing database found. Creating new persistent database store.');
      this.persist();
    }

    this.isInitialized = true;
  }

  private static persist(): void {
    try {
      const dump: DatabaseSchema = {
        users: Object.fromEntries(this.users),
        usersByTelegramId: Object.fromEntries(this.usersByTelegramId),
        wallets: Object.fromEntries(this.wallets),
        transactions: Object.fromEntries(this.transactions),
      };
      fs.writeFileSync(TMP_FILE, JSON.stringify(dump, null, 2), 'utf-8');
      fs.renameSync(TMP_FILE, DB_FILE);
    } catch (err: any) {
      console.error('⚠️ Database persist error:', err.message);
    }
  }

  static async checkHealth(): Promise<DbHealthResult> {
    const start = Date.now();
    this.init();
    return {
      ok: true,
      backend: 'json',
      latencyMs: Date.now() - start,
      database: 'edilbet_db.json',
    };
  }

  static async getUserByTelegramId(telegramId: number): Promise<User | null> {
    this.init();
    const userId = this.usersByTelegramId.get(telegramId);
    if (!userId) return null;
    return this.users.get(userId) || null;
  }

  static async getUserById(id: string): Promise<User | null> {
    this.init();
    return this.users.get(id) || null;
  }

  static async saveUser(user: User): Promise<void> {
    this.init();
    this.users.set(user.id, user);
    if (user.telegramId) {
      this.usersByTelegramId.set(user.telegramId, user.id);
    }
    this.persist();
  }

  static async updateUserPhone(telegramId: number, phone: string): Promise<User | null> {
    this.init();
    const userId = this.usersByTelegramId.get(telegramId);
    if (userId) {
      const user = this.users.get(userId);
      if (user) {
        user.phoneNumber = phone;
        this.persist();
        return user;
      }
    }
    return null;
  }

  static async countUsers(): Promise<number> {
    this.init();
    return this.users.size;
  }

  static async getWallet(userId: string): Promise<Wallet | null> {
    this.init();
    const w = this.wallets.get(userId);
    return w ? { ...w } : null;
  }

  static async saveWallet(wallet: Wallet): Promise<void> {
    this.init();
    this.wallets.set(wallet.userId, { ...wallet });
    this.persist();
  }

  static async saveTransaction(tx: Transaction): Promise<void> {
    this.init();
    this.transactions.set(tx.id, { ...tx });
    this.persist();
  }

  static async getTransactionById(id: string): Promise<Transaction | null> {
    this.init();
    const tx = this.transactions.get(id);
    return tx ? { ...tx } : null;
  }

  static async getTransactionByReference(code: string): Promise<Transaction | null> {
    this.init();
    const trimmed = code.trim().toUpperCase();
    for (const tx of this.transactions.values()) {
      if (tx.referenceCode && tx.referenceCode.trim().toUpperCase() === trimmed) {
        return { ...tx };
      }
    }
    return null;
  }

  static async getUserTransactions(userId: string): Promise<Transaction[]> {
    this.init();
    return Array.from(this.transactions.values())
      .filter((t) => t.userId === userId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  static async getPendingDeposits(): Promise<Transaction[]> {
    this.init();
    return Array.from(this.transactions.values())
      .filter((t) => t.type === 'DEPOSIT' && t.status === 'PENDING')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  static async getPendingWithdrawals(): Promise<Transaction[]> {
    this.init();
    return Array.from(this.transactions.values())
      .filter((t) => t.type === 'WITHDRAWAL' && t.status === 'PENDING')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  static async getPlatformStats() {
    this.init();
    let totalDeposited = 0;
    let totalWithdrawn = 0;
    let totalBalance = 0;

    for (const w of this.wallets.values()) {
      totalDeposited += w.totalDeposited || 0;
      totalWithdrawn += w.totalWithdrawn || 0;
      totalBalance += w.availableBalance || 0;
    }

    return {
      totalUsers: this.users.size,
      totalWallets: this.wallets.size,
      totalDeposited: parseFloat(totalDeposited.toFixed(2)),
      totalWithdrawn: parseFloat(totalWithdrawn.toFixed(2)),
      totalBalance: parseFloat(totalBalance.toFixed(2)),
      totalTransactions: this.transactions.size,
      recentUsers: Array.from(this.users.values()).slice(-10).reverse(),
    };
  }

  static async debitStake(userId: string, stake: number, type: TransactionType, meta?: string): Promise<{ wallet: Wallet; transaction: Transaction }> {
    let wallet = await this.getWallet(userId);
    if (!wallet) {
      const isAdmin = userId === 'EB-741891' || userId.includes('8148611275');
      wallet = {
        userId,
        currency: 'ETB',
        availableBalance: isAdmin ? 196.21 : 0.0,
        bonusBalance: 0.0,
        wagerRemaining: 0.0,
        totalDeposited: 0.0,
        totalWithdrawn: 0.0,
        updatedAt: new Date().toISOString(),
      };
    }
    if (wallet.availableBalance < stake) {
      throw new Error(`Insufficient balance. Required: ${stake} ETB, Available: ${wallet.availableBalance} ETB`);
    }
    wallet.availableBalance = parseFloat((wallet.availableBalance - stake).toFixed(2));
    wallet.updatedAt = new Date().toISOString();
    if (wallet.wagerRemaining > 0) {
      wallet.wagerRemaining = Math.max(0, parseFloat((wallet.wagerRemaining - stake).toFixed(2)));
    }
    await this.saveWallet(wallet);

    const tx: Transaction = {
      id: uuidv4(),
      orderNumber: `TX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`,
      userId,
      username: meta || 'Player',
      type,
      amount: -stake,
      fee: 0,
      paymentMethod: 'WALLET',
      status: 'COMPLETED',
      createdAt: new Date().toISOString(),
      settledAt: new Date().toISOString(),
    };
    await this.saveTransaction(tx);
    return { wallet, transaction: tx };
  }

  static async creditWin(userId: string, payout: number, type: TransactionType, meta?: string): Promise<{ wallet: Wallet; transaction: Transaction }> {
    let wallet = await this.getWallet(userId);
    if (!wallet) {
      const isAdmin = userId === 'EB-741891' || userId.includes('8148611275');
      wallet = {
        userId,
        currency: 'ETB',
        availableBalance: isAdmin ? 196.21 : 0.0,
        bonusBalance: 0.0,
        wagerRemaining: 0.0,
        totalDeposited: 0.0,
        totalWithdrawn: 0.0,
        updatedAt: new Date().toISOString(),
      };
    }
    wallet.availableBalance = parseFloat((wallet.availableBalance + payout).toFixed(2));
    wallet.updatedAt = new Date().toISOString();
    await this.saveWallet(wallet);

    const tx: Transaction = {
      id: uuidv4(),
      orderNumber: `WIN-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`,
      userId,
      username: meta || 'Player',
      type,
      amount: payout,
      fee: 0,
      paymentMethod: 'WALLET',
      status: 'COMPLETED',
      createdAt: new Date().toISOString(),
      settledAt: new Date().toISOString(),
    };
    await this.saveTransaction(tx);
    return { wallet, transaction: tx };
  }
}
