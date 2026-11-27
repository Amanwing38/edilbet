"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DBService = void 0;
exports.isPostgresBackend = isPostgresBackend;
const jsonDatabase_js_1 = require("./jsonDatabase.js");
const pgDatabase_js_1 = require("./pgDatabase.js");
const pgPool_js_1 = require("./pgPool.js");
function isPostgresBackend() {
    return (process.env.DB_BACKEND || 'json').toLowerCase() === 'postgres';
}
class DBService {
    static async init() {
        if (isPostgresBackend()) {
            (0, pgPool_js_1.validatePgConfig)();
            await pgDatabase_js_1.PgDBService.init();
        }
        else {
            jsonDatabase_js_1.JsonDBService.init();
        }
    }
    static async checkHealth() {
        if (isPostgresBackend()) {
            return pgDatabase_js_1.PgDBService.checkHealth();
        }
        return jsonDatabase_js_1.JsonDBService.checkHealth();
    }
    static async getUserByTelegramId(telegramId) {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getUserByTelegramId(telegramId);
        return jsonDatabase_js_1.JsonDBService.getUserByTelegramId(telegramId);
    }
    static async getUserById(id) {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getUserById(id);
        return jsonDatabase_js_1.JsonDBService.getUserById(id);
    }
    static async saveUser(user) {
        if (isPostgresBackend()) {
            // PgDBService uses getOrCreateUser / updateUserPhone
            return;
        }
        return jsonDatabase_js_1.JsonDBService.saveUser(user);
    }
    static async updateUserPhone(telegramId, phone) {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.updateUserPhone(telegramId, phone);
        return jsonDatabase_js_1.JsonDBService.updateUserPhone(telegramId, phone);
    }
    static async countUsers() {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.countUsers();
        return jsonDatabase_js_1.JsonDBService.countUsers();
    }
    static async getWallet(userId) {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getOrCreateWallet(userId);
        return jsonDatabase_js_1.JsonDBService.getWallet(userId);
    }
    static async saveWallet(wallet) {
        if (isPostgresBackend())
            return;
        return jsonDatabase_js_1.JsonDBService.saveWallet(wallet);
    }
    static async saveTransaction(tx) {
        if (isPostgresBackend())
            return;
        return jsonDatabase_js_1.JsonDBService.saveTransaction(tx);
    }
    static async getTransactionById(id) {
        if (isPostgresBackend())
            return null;
        return jsonDatabase_js_1.JsonDBService.getTransactionById(id);
    }
    static async getTransactionByReference(code) {
        if (isPostgresBackend())
            return null;
        return jsonDatabase_js_1.JsonDBService.getTransactionByReference(code);
    }
    static async getUserTransactions(userId) {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getUserTransactions(userId);
        return jsonDatabase_js_1.JsonDBService.getUserTransactions(userId);
    }
    static async getPendingDeposits() {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getPendingDeposits();
        return jsonDatabase_js_1.JsonDBService.getPendingDeposits();
    }
    static async getPendingWithdrawals() {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getPendingWithdrawals();
        return jsonDatabase_js_1.JsonDBService.getPendingWithdrawals();
    }
    static async getPlatformStats() {
        if (isPostgresBackend())
            return pgDatabase_js_1.PgDBService.getPlatformStats();
        return jsonDatabase_js_1.JsonDBService.getPlatformStats();
    }
}
exports.DBService = DBService;
