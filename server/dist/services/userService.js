"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.UserService = void 0;
const walletService_js_1 = require("./walletService.js");
const database_js_1 = require("../db/database.js");
const pgDatabase_js_1 = require("../db/pgDatabase.js");
const jsonDatabase_js_1 = require("../db/jsonDatabase.js");
class UserService {
    static async getOrCreateUser(params) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.getOrCreateUser(params);
        }
        let user = await jsonDatabase_js_1.JsonDBService.getUserByTelegramId(params.telegramId);
        let isNew = false;
        if (!user) {
            isNew = true;
            const count = await jsonDatabase_js_1.JsonDBService.countUsers();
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
            await jsonDatabase_js_1.JsonDBService.saveUser(user);
        }
        else {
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
                await jsonDatabase_js_1.JsonDBService.saveUser(user);
            }
        }
        const wallet = await walletService_js_1.WalletService.getOrCreateWallet(user.id);
        return { user, wallet, isNew };
    }
    static async updateUserPhone(telegramId, phoneNumber) {
        const user = await database_js_1.DBService.updateUserPhone(telegramId, phoneNumber);
        return user || undefined;
    }
    static async getUserById(id) {
        const user = await database_js_1.DBService.getUserById(id);
        return user || undefined;
    }
    static async getUserByTelegramId(telegramId) {
        const user = await database_js_1.DBService.getUserByTelegramId(telegramId);
        return user || undefined;
    }
}
exports.UserService = UserService;
