import { User, Wallet, Transaction } from '../types.js';
import { JsonDBService } from './jsonDatabase.js';
import { PgDBService } from './pgDatabase.js';
import { DbHealthResult, validatePgConfig } from './pgPool.js';

export function isPostgresBackend(): boolean {
  return (process.env.DB_BACKEND || 'json').toLowerCase() === 'postgres';
}

export class DBService {
  static async init(): Promise<void> {
    if (isPostgresBackend()) {
      validatePgConfig();
      await PgDBService.init();
    } else {
      JsonDBService.init();
    }
  }

  static async checkHealth(): Promise<DbHealthResult> {
    if (isPostgresBackend()) {
      return PgDBService.checkHealth();
    }
    return JsonDBService.checkHealth();
  }

  static async getUserByTelegramId(telegramId: number): Promise<User | null> {
    if (isPostgresBackend()) return PgDBService.getUserByTelegramId(telegramId);
    return JsonDBService.getUserByTelegramId(telegramId);
  }

  static async getUserById(id: string): Promise<User | null> {
    if (isPostgresBackend()) return PgDBService.getUserById(id);
    return JsonDBService.getUserById(id);
  }

  static async saveUser(user: User): Promise<void> {
    if (isPostgresBackend()) {
      // PgDBService uses getOrCreateUser / updateUserPhone
      return;
    }
    return JsonDBService.saveUser(user);
  }

  static async updateUserPhone(telegramId: number, phone: string): Promise<User | null> {
    if (isPostgresBackend()) return PgDBService.updateUserPhone(telegramId, phone);
    return JsonDBService.updateUserPhone(telegramId, phone);
  }

  static async countUsers(): Promise<number> {
    if (isPostgresBackend()) return PgDBService.countUsers();
    return JsonDBService.countUsers();
  }

  static async getWallet(userId: string): Promise<Wallet | null> {
    if (isPostgresBackend()) return PgDBService.getOrCreateWallet(userId);
    return JsonDBService.getWallet(userId);
  }

  static async saveWallet(wallet: Wallet): Promise<void> {
    if (isPostgresBackend()) return;
    return JsonDBService.saveWallet(wallet);
  }

  static async saveTransaction(tx: Transaction): Promise<void> {
    if (isPostgresBackend()) return;
    return JsonDBService.saveTransaction(tx);
  }

  static async getTransactionById(id: string): Promise<Transaction | null> {
    if (isPostgresBackend()) return null;
    return JsonDBService.getTransactionById(id);
  }

  static async getTransactionByReference(code: string): Promise<Transaction | null> {
    if (isPostgresBackend()) return null;
    return JsonDBService.getTransactionByReference(code);
  }

  static async getUserTransactions(userId: string): Promise<Transaction[]> {
    if (isPostgresBackend()) return PgDBService.getUserTransactions(userId);
    return JsonDBService.getUserTransactions(userId);
  }

  static async getPendingDeposits(): Promise<Transaction[]> {
    if (isPostgresBackend()) return PgDBService.getPendingDeposits();
    return JsonDBService.getPendingDeposits();
  }

  static async getPendingWithdrawals(): Promise<Transaction[]> {
    if (isPostgresBackend()) return PgDBService.getPendingWithdrawals();
    return JsonDBService.getPendingWithdrawals();
  }

  static async getPlatformStats() {
    if (isPostgresBackend()) return PgDBService.getPlatformStats();
    return JsonDBService.getPlatformStats();
  }
}
