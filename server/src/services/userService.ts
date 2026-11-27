import { User, Wallet } from '../types.js';
import { WalletService } from './walletService.js';
import { DBService, isPostgresBackend } from '../db/database.js';
import { PgDBService } from '../db/pgDatabase.js';
import { JsonDBService } from '../db/jsonDatabase.js';

export class UserService {
  static async getOrCreateUser(params: {
    telegramId: number;
    username?: string;
    firstName?: string;
    referredBy?: string;
    authSource?: 'TELEGRAM_BOT' | 'TELEGRAM_MINIAPP' | 'ADMIN_API';
  }): Promise<{ user: User; wallet: Wallet; isNew: boolean }> {
    if (isPostgresBackend()) {
      return PgDBService.getOrCreateUser(params);
    }

    let user = await JsonDBService.getUserByTelegramId(params.telegramId);
    let isNew = false;

    if (!user) {
      isNew = true;
      const count = await JsonDBService.countUsers();
      const id = `EB-${741891 + count}`;
      user = {
        id,
        telegramId: params.telegramId,
        username: params.username || `Player_${params.telegramId.toString().slice(-4)}`,
        firstName: params.firstName || 'Player',
        language: 'am',
        role: params.telegramId === 8148611275 ? 'admin' : 'user',
        referredBy: params.referredBy,
        createdAt: new Date().toISOString(),
      };
      await JsonDBService.saveUser(user);
    } else {
      let updated = false;
      if (params.username && params.username !== user.username) {
        user.username = params.username;
        updated = true;
      }
      if (params.firstName && params.firstName !== user.firstName) {
        user.firstName = params.firstName;
        updated = true;
      }
      if (updated) {
        await JsonDBService.saveUser(user);
      }
    }

    const wallet = await WalletService.getOrCreateWallet(user.id);
    return { user, wallet, isNew };
  }

  static async updateUserPhone(telegramId: number, phoneNumber: string): Promise<User | undefined> {
    const user = await DBService.updateUserPhone(telegramId, phoneNumber);
    return user || undefined;
  }

  static async getUserById(id: string): Promise<User | undefined> {
    const user = await DBService.getUserById(id);
    return user || undefined;
  }

  static async getUserByTelegramId(telegramId: number): Promise<User | undefined> {
    const user = await DBService.getUserByTelegramId(telegramId);
    return user || undefined;
  }
}
