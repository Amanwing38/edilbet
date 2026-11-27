"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WalletService = void 0;
const database_js_1 = require("../db/database.js");
const jsonDatabase_js_1 = require("../db/jsonDatabase.js");
const pgDatabase_js_1 = require("../db/pgDatabase.js");
const uuid_1 = require("uuid");
class WalletService {
    // Platform Cashier Configuration
    static TELEBIRR_RECIPIENT = '0938749239';
    static CBE_RECIPIENT = '1000450457047';
    // Limits & Fees
    static MIN_DEPOSIT = 50;
    static MAX_DEPOSIT = 10000;
    static MIN_WITHDRAWAL = 50;
    static MAX_WITHDRAWAL = 10000;
    static WITHDRAWAL_FEE = 50; // Fixed 50 ETB transfer fee
    static DAILY_WITHDRAWAL_LIMIT = 20000;
    static async getOrCreateWallet(userId) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.getOrCreateWallet(userId);
        }
        let wallet = await jsonDatabase_js_1.JsonDBService.getWallet(userId);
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
            await jsonDatabase_js_1.JsonDBService.saveWallet(wallet);
        }
        return wallet;
    }
    static async debitStake(userId, stake, type, meta) {
        if ((0, database_js_1.isPostgresBackend)()) {
            const { wallet } = await pgDatabase_js_1.PgDBService.debitStake(userId, stake, type, meta);
            return wallet;
        }
        const { wallet } = await jsonDatabase_js_1.JsonDBService.debitStake(userId, stake, type, meta);
        return wallet;
    }
    static async creditWin(userId, payout, type, meta) {
        if ((0, database_js_1.isPostgresBackend)()) {
            const { wallet } = await pgDatabase_js_1.PgDBService.creditWin(userId, payout, type, meta);
            return wallet;
        }
        const { wallet } = await jsonDatabase_js_1.JsonDBService.creditWin(userId, payout, type, meta);
        return wallet;
    }
    static async createDepositOrder(params) {
        const { userId, username, amount, paymentMethod, senderPhone } = params;
        if (amount < this.MIN_DEPOSIT || amount > this.MAX_DEPOSIT) {
            throw new Error(`Deposit amount must be between ${this.MIN_DEPOSIT} and ${this.MAX_DEPOSIT} ETB.`);
        }
        if (!senderPhone || senderPhone.length < 9) {
            throw new Error('Please provide a valid 10-digit phone number (e.g. 09xxxxxxxx).');
        }
        const recipientPhone = paymentMethod === 'TELEBIRR' ? this.TELEBIRR_RECIPIENT : undefined;
        const recipientAccount = paymentMethod === 'CBE_BIRR' ? this.CBE_RECIPIENT : undefined;
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.createDepositOrder({
                userId,
                username,
                amount,
                paymentMethod,
                senderPhone,
                recipientPhone,
                recipientAccount,
            });
        }
        const orderNumber = `ORD-${Date.now().toString().slice(-6)}`;
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        const order = {
            id: (0, uuid_1.v4)(),
            orderNumber,
            userId,
            username,
            type: 'DEPOSIT',
            amount,
            fee: 0,
            paymentMethod,
            senderPhone,
            recipientPhone,
            recipientAccount,
            status: 'PENDING',
            createdAt: new Date().toISOString(),
            expiresAt,
        };
        await jsonDatabase_js_1.JsonDBService.saveTransaction(order);
        return order;
    }
    static async submitDepositProof(orderId, referenceCode) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.submitDepositProof(orderId, referenceCode);
        }
        const order = await jsonDatabase_js_1.JsonDBService.getTransactionById(orderId);
        if (!order) {
            throw new Error('Deposit order not found.');
        }
        if (order.status === 'COMPLETED' || order.status === 'APPROVED') {
            const wallet = await this.getOrCreateWallet(order.userId);
            return { order, wallet };
        }
        const trimmedCode = referenceCode.trim().toUpperCase();
        if (!trimmedCode || trimmedCode.length < 3) {
            throw new Error('Please provide a valid payment reference code.');
        }
        const existing = await jsonDatabase_js_1.JsonDBService.getTransactionByReference(trimmedCode);
        if (existing && existing.id !== order.id) {
            throw new Error('This Transaction ID has already been submitted or approved. Duplicate submissions are not allowed.');
        }
        // Record proof while keeping status PENDING — unverified proofs NEVER credit the wallet
        order.referenceCode = trimmedCode;
        order.status = 'PENDING';
        order.adminNote = 'Customer submitted payment proof. Awaiting admin verification.';
        await jsonDatabase_js_1.JsonDBService.saveTransaction(order);
        const wallet = await this.getOrCreateWallet(order.userId);
        return { order, wallet };
    }
    static async approveDeposit(orderId, adminUsername, adminTelegramId) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.approveDeposit(orderId, adminUsername, adminTelegramId);
        }
        const order = await jsonDatabase_js_1.JsonDBService.getTransactionById(orderId);
        if (!order) {
            throw new Error('Deposit order not found.');
        }
        const wallet = await this.getOrCreateWallet(order.userId);
        if (order.status === 'APPROVED' || order.status === 'COMPLETED') {
            return { order, wallet };
        }
        order.status = 'APPROVED';
        order.settledAt = new Date().toISOString();
        order.adminNote = `Approved by admin ${adminUsername} via SMS verification.`;
        await jsonDatabase_js_1.JsonDBService.saveTransaction(order);
        wallet.availableBalance = parseFloat((wallet.availableBalance + order.amount).toFixed(2));
        wallet.totalDeposited = parseFloat((wallet.totalDeposited + order.amount).toFixed(2));
        wallet.updatedAt = new Date().toISOString();
        await jsonDatabase_js_1.JsonDBService.saveWallet(wallet);
        return { order, wallet };
    }
    static async rejectDeposit(orderId, reason, adminUsername = 'Admin', adminTelegramId) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.rejectDeposit(orderId, reason, adminUsername, adminTelegramId);
        }
        const order = await jsonDatabase_js_1.JsonDBService.getTransactionById(orderId);
        if (!order) {
            throw new Error('Deposit order not found.');
        }
        order.status = 'REJECTED';
        order.adminNote = reason || 'Deposit rejected: SMS proof did not match platform account.';
        order.settledAt = new Date().toISOString();
        await jsonDatabase_js_1.JsonDBService.saveTransaction(order);
        return order;
    }
    static async requestWithdrawal(params) {
        const { userId, username, amount, paymentMethod, phone, cbeAccount, accountHolderName } = params;
        const fee = this.WITHDRAWAL_FEE;
        if (amount < this.MIN_WITHDRAWAL) {
            throw new Error(`ዝቅተኛ የማውጣት መጠን ${this.MIN_WITHDRAWAL} ብር ነው። (Minimum withdrawal is ${this.MIN_WITHDRAWAL} ETB)`);
        }
        if (amount > this.MAX_WITHDRAWAL) {
            throw new Error(`ከፍተኛ የማውጣት መጠን በአንድ ጊዜ ${this.MAX_WITHDRAWAL} ብር ነው። (Maximum withdrawal is ${this.MAX_WITHDRAWAL} ETB)`);
        }
        if (paymentMethod === 'TELEBIRR') {
            if (!phone || phone.trim().length < 9) {
                throw new Error('እባክዎ ትክክለኛ የቴሌብር ስልክ ቁጥር ያስገቡ! (Please enter a valid Telebirr phone number)');
            }
        }
        else {
            if (!cbeAccount || cbeAccount.trim().length < 10) {
                throw new Error('እባክዎ ትክክለኛ የንግድ ባንክ (CBE) ሂሳብ ቁጥር ያስገቡ! (Please enter a valid 13-digit CBE account number)');
            }
            if (!accountHolderName || accountHolderName.trim().length < 3) {
                throw new Error('እባክዎ የሂሳብ ባለቤቱን ሙሉ ስም ያስገቡ! (Please enter the CBE account holder full name)');
            }
        }
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.requestWithdrawal({
                userId,
                username,
                amount,
                fee,
                paymentMethod,
                phone,
                cbeAccount,
                accountHolderName,
            });
        }
        const wallet = await this.getOrCreateWallet(userId);
        const totalDebit = parseFloat((amount + fee).toFixed(2));
        if (wallet.availableBalance < totalDebit) {
            throw new Error(`ቀሪ ሂሳብዎ በቂ አይደለም! ${amount} ብር ለማውጣት ከ 50 ብር የዝውውር ክፍያ ጋር ድምር ${totalDebit} ብር በሂሳብዎ ውስጥ ሊኖር ይገባል። የአሁኑ ቀሪ ሂሳብዎ: ${wallet.availableBalance.toFixed(2)} ብር ነው።`);
        }
        let bonusCancelled = false;
        if (wallet.bonusBalance > 0 || wallet.wagerRemaining > 0) {
            wallet.bonusBalance = 0;
            wallet.wagerRemaining = 0;
            bonusCancelled = true;
        }
        wallet.availableBalance = parseFloat((wallet.availableBalance - totalDebit).toFixed(2));
        wallet.totalWithdrawn = parseFloat((wallet.totalWithdrawn + amount).toFixed(2));
        wallet.updatedAt = new Date().toISOString();
        await jsonDatabase_js_1.JsonDBService.saveWallet(wallet);
        const tx = {
            id: (0, uuid_1.v4)(),
            orderNumber: `WD-${Date.now().toString().slice(-6)}`,
            userId,
            username,
            type: 'WITHDRAWAL',
            amount: -amount,
            fee,
            paymentMethod,
            recipientPhone: phone,
            recipientAccount: cbeAccount,
            accountHolderName,
            status: 'PENDING',
            createdAt: new Date().toISOString(),
        };
        await jsonDatabase_js_1.JsonDBService.saveTransaction(tx);
        return { transaction: tx, wallet, bonusCancelled };
    }
    static async completeWithdrawal(txId, adminUsername, adminTelegramId) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.completeWithdrawal(txId, adminUsername, adminTelegramId);
        }
        const tx = await jsonDatabase_js_1.JsonDBService.getTransactionById(txId);
        if (!tx)
            throw new Error('Transaction not found.');
        if (tx.status === 'COMPLETED')
            return tx;
        tx.status = 'COMPLETED';
        tx.settledAt = new Date().toISOString();
        tx.adminNote = `Paid & dispatched by admin ${adminUsername}`;
        await jsonDatabase_js_1.JsonDBService.saveTransaction(tx);
        return tx;
    }
    static async rejectWithdrawal(txId, reason, adminUsername = 'Admin', adminTelegramId) {
        if ((0, database_js_1.isPostgresBackend)()) {
            return pgDatabase_js_1.PgDBService.rejectWithdrawal(txId, reason, adminUsername, adminTelegramId);
        }
        const tx = await jsonDatabase_js_1.JsonDBService.getTransactionById(txId);
        if (!tx)
            throw new Error('Transaction not found.');
        if (tx.status === 'REJECTED') {
            const wallet = await this.getOrCreateWallet(tx.userId);
            return { transaction: tx, wallet };
        }
        tx.status = 'REJECTED';
        tx.settledAt = new Date().toISOString();
        tx.adminNote = reason || 'Withdrawal rejected by admin. Funds refunded.';
        await jsonDatabase_js_1.JsonDBService.saveTransaction(tx);
        const refundTotal = Math.abs(tx.amount) + (tx.fee || 50);
        const wallet = await this.getOrCreateWallet(tx.userId);
        wallet.availableBalance = parseFloat((wallet.availableBalance + refundTotal).toFixed(2));
        wallet.totalWithdrawn = Math.max(0, parseFloat((wallet.totalWithdrawn - Math.abs(tx.amount)).toFixed(2)));
        wallet.updatedAt = new Date().toISOString();
        await jsonDatabase_js_1.JsonDBService.saveWallet(wallet);
        return { transaction: tx, wallet };
    }
    static async getUserTransactions(userId) {
        return database_js_1.DBService.getUserTransactions(userId);
    }
    static async getPendingDeposits() {
        return database_js_1.DBService.getPendingDeposits();
    }
    static async getPendingWithdrawals() {
        return database_js_1.DBService.getPendingWithdrawals();
    }
}
exports.WalletService = WalletService;
