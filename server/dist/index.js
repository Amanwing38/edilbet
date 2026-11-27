"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const http_1 = __importDefault(require("http"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const socket_io_1 = require("socket.io");
const walletService_js_1 = require("./services/walletService.js");
const userService_js_1 = require("./services/userService.js");
const kenoEngine_js_1 = require("./games/kenoEngine.js");
const provablyFair_js_1 = require("./games/provablyFair.js");
const aviatorRoom_js_1 = require("./games/aviatorRoom.js");
const promotionService_js_1 = require("./services/promotionService.js");
const affiliateService_js_1 = require("./services/affiliateService.js");
const database_js_1 = require("./db/database.js");
const pgDatabase_js_1 = require("./db/pgDatabase.js");
const pgPool_js_1 = require("./db/pgPool.js");
const bot_js_1 = require("./bot.js");
process.on('uncaughtException', (err) => {
    console.error('Server Uncaught Exception (recovering):', err.message);
});
process.on('unhandledRejection', (reason) => {
    console.error('Server Unhandled Rejection (recovering):', reason?.message || reason);
});
const dockerPath = path_1.default.resolve(process.cwd(), 'client/dist');
const localPath = path_1.default.resolve(process.cwd(), '../client/dist');
const clientDistPath = fs_1.default.existsSync(dockerPath) ? dockerPath : localPath;
const app = (0, express_1.default)();
const server = http_1.default.createServer(app);
const io = new socket_io_1.Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});
app.use((0, cors_1.default)());
app.use(express_1.default.json());
app.use(express_1.default.static(clientDistPath));
// Initialize Aviator Real-time Engine (started after DBService.init())
const aviatorRoom = new aviatorRoom_js_1.AviatorRoom(io);
// Launch Telegram Bot (@EdilBet_bot) with Auto-Restart Polling (single-instance guard)
const BOT_TOKEN = process.env.BOT_TOKEN?.trim();
const BOT_POLLING_ENABLED = (process.env.BOT_POLLING_ENABLED || 'true').toLowerCase() !== 'false';
if (BOT_TOKEN && BOT_POLLING_ENABLED) {
    (0, bot_js_1.launchBot)(BOT_TOKEN, process.env.WEBAPP_URL || 'https://edilbet-tf82.onrender.com');
    (0, bot_js_1.registerSocketEmitter)((userId, wallet) => {
        io.emit('wallet_updated', { userId, wallet });
    });
}
else if (!BOT_TOKEN) {
    console.warn('⚠️ BOT_TOKEN is not defined in environment variables. Bot launch skipped.');
}
else {
    console.log('ℹ️ BOT_POLLING_ENABLED=false; Telegram polling disabled on this instance.');
}
// Keep-Alive Self Ping: only enabled when explicitly configured
if (process.env.ENABLE_RENDER_KEEPALIVE === 'true') {
    const keepAliveUrls = [
        'https://edilbet.onrender.com/api/health',
        'https://edilbet-tf82.onrender.com/api/health'
    ];
    setInterval(() => {
        keepAliveUrls.forEach((url) => {
            fetch(url)
                .then((res) => {
                if (!res.ok)
                    console.warn(`Keep-alive ping to ${url} returned ${res.status}`);
            })
                .catch(() => { });
        });
    }, 3 * 60 * 1000);
}
// Helper to get active user ID from request
function getUserId(req) {
    const headerId = req.headers['x-user-id'];
    const queryId = req.query.userId;
    const bodyId = req.body?.userId;
    return headerId || queryId || bodyId || 'EB-741891';
}
// ------------------------------------
// REST API ROUTES
// ------------------------------------
app.get('/api/health', async (req, res) => {
    const db = await database_js_1.DBService.checkHealth();
    res.status(db.ok ? 200 : 503).json({
        status: db.ok ? 'ok' : 'degraded',
        brand: 'Edil Bet (ዕድል ቤት)',
        db,
        time: new Date().toISOString()
    });
});
app.get('/api/health/db', async (req, res) => {
    const db = await database_js_1.DBService.checkHealth();
    res.status(db.ok ? 200 : 503).json({
        status: db.ok ? 'connected' : 'disconnected',
        ...db,
        time: new Date().toISOString()
    });
});
// User Authentication & Registration from Telegram
app.post('/api/user/auth', async (req, res) => {
    try {
        const { telegramId, username, firstName, referredBy } = req.body;
        const tgIdNum = Number(telegramId) || 8148611275;
        const { user, wallet, isNew } = await userService_js_1.UserService.getOrCreateUser({
            telegramId: tgIdNum,
            username: username || 'Player',
            firstName: firstName || 'Player',
            referredBy,
            authSource: 'TELEGRAM_MINIAPP'
        });
        res.json({ success: true, user, wallet, isNew });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// User & Wallet
app.get('/api/user/me', async (req, res) => {
    const userId = getUserId(req);
    const user = (await userService_js_1.UserService.getUserById(userId)) || {
        id: userId,
        telegramId: 8148611275,
        username: 'DriveAddis',
        firstName: 'DriveAddis',
        role: 'admin',
        language: 'am'
    };
    const wallet = await walletService_js_1.WalletService.getOrCreateWallet(userId);
    res.json({ user, wallet });
});
app.get('/api/wallet', async (req, res) => {
    const userId = getUserId(req);
    const wallet = await walletService_js_1.WalletService.getOrCreateWallet(userId);
    const transactions = await walletService_js_1.WalletService.getUserTransactions(userId);
    res.json({
        wallet,
        transactions,
        limits: {
            minDeposit: walletService_js_1.WalletService.MIN_DEPOSIT,
            maxDeposit: walletService_js_1.WalletService.MAX_DEPOSIT,
            minWithdrawal: walletService_js_1.WalletService.MIN_WITHDRAWAL,
            maxWithdrawal: walletService_js_1.WalletService.MAX_WITHDRAWAL,
            dailyWithdrawalLimit: walletService_js_1.WalletService.DAILY_WITHDRAWAL_LIMIT,
            telebirrRecipient: walletService_js_1.WalletService.TELEBIRR_RECIPIENT,
            cbeRecipient: walletService_js_1.WalletService.CBE_RECIPIENT
        }
    });
});
// Deposit Orders
app.post('/api/wallet/deposit', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { amount, paymentMethod, senderPhone, username } = req.body;
        const order = await walletService_js_1.WalletService.createDepositOrder({
            userId,
            username: username || 'Player',
            amount: Number(amount),
            paymentMethod: paymentMethod || 'TELEBIRR',
            senderPhone: senderPhone || '0938749239'
        });
        res.json({ success: true, order });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
app.post('/api/wallet/deposit/confirm', async (req, res) => {
    try {
        const { orderId, referenceCode } = req.body;
        const { order, wallet } = await walletService_js_1.WalletService.submitDepositProof(orderId, referenceCode);
        (0, bot_js_1.notifyAdminNewDeposit)(order);
        res.json({ success: true, order, wallet, message: 'Deposit proof submitted! Pending admin verification.' });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// Withdrawals
app.post('/api/wallet/withdraw', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { amount, paymentMethod, phone, cbeAccount, accountHolderName, username } = req.body;
        const result = await walletService_js_1.WalletService.requestWithdrawal({
            userId,
            username: username || 'Player',
            amount: Number(amount),
            paymentMethod: paymentMethod === 'CBE_BIRR' || paymentMethod === 'CBE_BANK' ? 'CBE_BIRR' : 'TELEBIRR',
            phone,
            cbeAccount,
            accountHolderName
        });
        io.emit('wallet_updated', { userId, wallet: result.wallet });
        (0, bot_js_1.notifyAdminNewWithdrawal)(result.transaction);
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// Admin Cashier Endpoints
app.get('/api/admin/stats', async (req, res) => {
    res.json({ success: true, stats: await database_js_1.DBService.getPlatformStats() });
});
app.get('/api/admin/deposits', async (req, res) => {
    const pending = await walletService_js_1.WalletService.getPendingDeposits();
    res.json({ pending });
});
app.post('/api/admin/deposits/:id/approve', async (req, res) => {
    try {
        const result = await walletService_js_1.WalletService.approveDeposit(req.params.id, 'Admin');
        io.emit('wallet_updated', { userId: result.order.userId, wallet: result.wallet });
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
app.post('/api/admin/deposits/:id/reject', async (req, res) => {
    try {
        const { reason } = req.body;
        const rejected = await walletService_js_1.WalletService.rejectDeposit(req.params.id, reason, 'Admin');
        res.json({ success: true, order: rejected });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// Fast Keno Game
app.post('/api/games/keno/play', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { pickedNumbers, stake } = req.body;
        const stakeNum = Number(stake) || 10;
        const serverSeed = provablyFair_js_1.ProvablyFair.generateServerSeed();
        const serverSeedHash = provablyFair_js_1.ProvablyFair.hashSeed(serverSeed);
        const clientSeed = 'keno-client-seed';
        const drawnNumbers = provablyFair_js_1.ProvablyFair.generateKenoDraw(serverSeed, clientSeed, Date.now());
        const evalResult = kenoEngine_js_1.KenoEngine.evaluate(pickedNumbers, drawnNumbers, stakeNum);
        let finalWallet;
        if ((0, database_js_1.isPostgresBackend)()) {
            const saved = await pgDatabase_js_1.PgDBService.playKenoAtomic({
                userId,
                pickedNumbers,
                drawnNumbers,
                matchedNumbers: evalResult.matchedNumbers,
                matchedCount: evalResult.matchedCount,
                multiplier: evalResult.multiplier,
                stake: stakeNum,
                payout: evalResult.payout,
                serverSeed,
                serverSeedHash,
                clientSeed
            });
            finalWallet = saved.wallet;
        }
        else {
            finalWallet = await walletService_js_1.WalletService.debitStake(userId, stakeNum, 'KENO_BET', `Keno Play (${pickedNumbers.length} numbers)`);
            if (evalResult.payout > 0) {
                finalWallet = await walletService_js_1.WalletService.creditWin(userId, evalResult.payout, 'KENO_WIN', `Keno Win (${evalResult.matchedCount} hits)`);
            }
        }
        io.emit('wallet_updated', { userId, wallet: finalWallet });
        res.json({
            success: true,
            pickedNumbers,
            drawnNumbers,
            matchedNumbers: evalResult.matchedNumbers,
            matchedCount: evalResult.matchedCount,
            multiplier: evalResult.multiplier,
            payout: evalResult.payout,
            wallet: finalWallet
        });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// Chicken Road Mini-Game (Chicken 2 Road)
app.post('/api/games/chicken-road/step', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { stepIndex, currentMultiplier, isCashingOut, stake, difficulty, gameId } = req.body;
        const stakeNum = Math.max(1, Number(stake) || 4);
        const diff = (difficulty || 'low').toLowerCase();
        const activeDiff = diff === 'easy' || diff === 'low' ? 'low' : diff === 'hard' || diff === 'daredevil' || diff === 'high' ? 'high' : 'medium';
        // Cash out win
        if (isCashingOut) {
            const mult = Number(currentMultiplier) || 1.0;
            if ((0, database_js_1.isPostgresBackend)()) {
                const resPg = await pgDatabase_js_1.PgDBService.cashoutChickenRoadAtomic({
                    gameId,
                    userId,
                    fallbackMultiplier: mult
                });
                io.emit('wallet_updated', { userId, wallet: resPg.wallet });
                return res.json({ success: true, cashedOut: true, gameId: resPg.gameId, payout: resPg.payout, wallet: resPg.wallet });
            }
            const payout = parseFloat((stakeNum * mult).toFixed(2));
            const wallet = await walletService_js_1.WalletService.creditWin(userId, payout, 'CHICKEN_WIN', `Chicken Road Cashout @ ${mult}x`);
            io.emit('wallet_updated', { userId, wallet });
            return res.json({ success: true, cashedOut: true, payout, wallet });
        }
        // Initial game start: debit stake
        if (stepIndex === 0) {
            if ((0, database_js_1.isPostgresBackend)()) {
                const started = await pgDatabase_js_1.PgDBService.startChickenRoadAtomic({ userId, difficulty: activeDiff, stake: stakeNum });
                io.emit('wallet_updated', { userId, wallet: started.wallet });
                return res.json({ success: true, started: true, gameId: started.gameId, wallet: started.wallet });
            }
            const wallet = await walletService_js_1.WalletService.debitStake(userId, stakeNum, 'CHICKEN_BET', `Chicken Road (${diff})`);
            io.emit('wallet_updated', { userId, wallet });
            return res.json({ success: true, started: true, wallet });
        }
        // 3 Difficulty tiers configuration
        const difficultyConfigs = {
            low: {
                survivalRate: 0.95,
                multipliers: [1.01, 1.03, 1.06, 1.10, 1.15, 1.21, 1.28, 1.36, 1.45, 1.56, 1.70, 1.88, 2.10, 2.40, 2.80, 3.40, 4.20, 5.50, 7.50, 10.00]
            },
            medium: {
                survivalRate: 0.84,
                multipliers: [1.05, 1.12, 1.25, 1.42, 1.65, 1.95, 2.35, 2.90, 3.65, 4.70, 6.20, 8.50, 12.00, 18.00, 30.00]
            },
            high: {
                survivalRate: 0.68,
                multipliers: [1.20, 1.50, 2.00, 2.80, 4.00, 6.00, 9.50, 16.00, 28.00, 50.00]
            }
        };
        const config = difficultyConfigs[activeDiff] || difficultyConfigs.low;
        const survives = Math.random() < config.survivalRate;
        const multIdx = Math.min(stepIndex - 1, config.multipliers.length - 1);
        const nextMult = config.multipliers[multIdx] || parseFloat((currentMultiplier * 1.15).toFixed(2));
        if ((0, database_js_1.isPostgresBackend)()) {
            await pgDatabase_js_1.PgDBService.stepChickenRoadAtomic({
                gameId,
                userId,
                stepIndex,
                survives,
                nextMultiplier: nextMult
            });
        }
        if (!survives) {
            const carTypes = ['truck', 'sport', 'sedan', 'van'];
            const carColors = ['#f44336', '#ffb300', '#2196f3', '#111827', '#e91e63'];
            const carType = carTypes[Math.floor(Math.random() * carTypes.length)];
            const carColor = carColors[Math.floor(Math.random() * carColors.length)];
            return res.json({
                success: true,
                crashed: true,
                carCrash: true,
                carType,
                carColor,
                payout: 0
            });
        }
        res.json({
            success: true,
            crashed: false,
            nextMultiplier: nextMult,
            isFinalLane: stepIndex >= config.multipliers.length
        });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// Slot Machine Spin
app.post('/api/games/slot/spin', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { gameId, stake } = req.body;
        const stakeNum = Number(stake) || 10;
        const symbols = ['🍒', '🍋', '🍇', '🔔', '⭐', '7️⃣'];
        const reel1 = symbols[Math.floor(Math.random() * symbols.length)];
        const reel2 = symbols[Math.floor(Math.random() * symbols.length)];
        const reel3 = symbols[Math.floor(Math.random() * symbols.length)];
        let multiplier = 0;
        if (reel1 === '7️⃣' && reel2 === '7️⃣' && reel3 === '7️⃣') {
            multiplier = 50;
        }
        else if (reel1 === reel2 && reel2 === reel3) {
            multiplier = 10;
        }
        else if (reel1 === reel2 || reel2 === reel3 || reel1 === reel3) {
            multiplier = 1.5;
        }
        const payout = parseFloat((stakeNum * multiplier).toFixed(2));
        let finalWallet;
        if ((0, database_js_1.isPostgresBackend)()) {
            const spun = await pgDatabase_js_1.PgDBService.spinSlotAtomic({
                userId,
                gameId: gameId || 'crazy-777',
                stake: stakeNum,
                reels: [reel1, reel2, reel3],
                multiplier,
                payout
            });
            finalWallet = spun.wallet;
        }
        else {
            finalWallet = await walletService_js_1.WalletService.debitStake(userId, stakeNum, 'SLOT_BET', `${gameId} Spin`);
            if (payout > 0) {
                finalWallet = await walletService_js_1.WalletService.creditWin(userId, payout, 'SLOT_WIN', `${gameId} Win`);
            }
        }
        res.json({
            success: true,
            reels: [reel1, reel2, reel3],
            multiplier,
            payout,
            wallet: finalWallet
        });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// Promotions
app.get('/api/promotions', async (req, res) => {
    res.json({
        promotions: await promotionService_js_1.PromotionService.getPromotions(),
        latestRain: await promotionService_js_1.PromotionService.getLatestMoneyRain()
    });
});
app.post('/api/promotions/redeem', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { code } = req.body;
        const result = await promotionService_js_1.PromotionService.redeemCoupon(userId, code);
        const wallet = result.wallet || (await walletService_js_1.WalletService.getOrCreateWallet(userId));
        res.json({ success: true, ...result, wallet });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
app.post('/api/promotions/claim-bonus', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { amount, reason } = req.body;
        const bonusNum = Number(amount) || 10;
        const wallet = await walletService_js_1.WalletService.creditWin(userId, bonusNum, 'MONEY_RAIN', reason || 'Bonus Reward');
        io.emit('wallet_updated', { userId, wallet });
        res.json({ success: true, wallet });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
app.get('/api/promotions/money-rain', async (req, res) => {
    res.json(await promotionService_js_1.PromotionService.getLatestMoneyRain());
});
app.post('/api/promotions/money-rain/trigger', async (req, res) => {
    const drop = await promotionService_js_1.PromotionService.triggerMoneyRain(420, 21);
    io.emit('money_rain_drop', drop);
    res.json({ success: true, drop });
});
// Affiliate Dashboard
app.get('/api/affiliate', async (req, res) => {
    const userId = getUserId(req);
    const user = await userService_js_1.UserService.getUserById(userId);
    const username = user?.username || 'Player';
    const profile = await affiliateService_js_1.AffiliateService.getOrCreateProfile(userId, username);
    const deepLink = affiliateService_js_1.AffiliateService.getDeepLink('@EdilBetET_bot', profile.affiliateCode);
    res.json({ profile, deepLink });
});
app.post('/api/affiliate/payout-number', async (req, res) => {
    try {
        const userId = getUserId(req);
        const { phone } = req.body;
        const updated = await affiliateService_js_1.AffiliateService.updatePayoutNumber(userId, phone);
        res.json({ success: true, profile: updated });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
app.post('/api/affiliate/withdraw', async (req, res) => {
    try {
        const userId = getUserId(req);
        const result = await affiliateService_js_1.AffiliateService.requestAffiliatePayout(userId);
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
// ------------------------------------
// SOCKET.IO REAL-TIME EVENTS
// ------------------------------------
io.on('connection', (socket) => {
    socket.emit('aviator_state', aviatorRoom.getState());
    socket.on('aviator_place_bet', async (data) => {
        try {
            const uId = data.userId || 'EB-741891';
            const uName = data.username || 'Player';
            const bet = await aviatorRoom.placeBet({
                userId: uId,
                username: uName,
                stake: Number(data.stake),
                autoCashout: data.autoCashout ? Number(data.autoCashout) : undefined,
                slot: data.slot || 1
            });
            socket.emit('aviator_bet_confirmed', { ...bet, slot: data.slot || 1 });
            const wallet = await walletService_js_1.WalletService.getOrCreateWallet(uId);
            socket.emit('wallet_updated', { userId: uId, wallet });
        }
        catch (err) {
            socket.emit('aviator_error', { message: err.message, slot: data.slot || 1 });
        }
    });
    socket.on('aviator_cancel_bet', async (data) => {
        try {
            const uId = data.userId || 'EB-741891';
            const bet = await aviatorRoom.cancelBet(data.betId || '', uId);
            socket.emit('aviator_bet_cancelled_success', { betId: bet.id, slot: data.slot || 1 });
            const wallet = await walletService_js_1.WalletService.getOrCreateWallet(uId);
            socket.emit('wallet_updated', { userId: uId, wallet });
        }
        catch (err) {
            socket.emit('aviator_error', { message: err.message, slot: data.slot || 1 });
        }
    });
    socket.on('aviator_cash_out', async (data) => {
        try {
            const uId = data.userId || 'EB-741891';
            const bet = await aviatorRoom.executeCashout(data.betId, data.multiplier, uId);
            socket.emit('aviator_cashout_success', { ...bet, slot: data.slot || 1 });
            const wallet = await walletService_js_1.WalletService.getOrCreateWallet(uId);
            socket.emit('wallet_updated', { userId: uId, wallet });
        }
        catch (err) {
            console.error('Aviator cashout error:', err.message);
            socket.emit('aviator_error', { message: err.message, slot: data.slot || 1 });
        }
    });
});
// Fallback for SPA routing
app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
        return next();
    }
    res.sendFile(path_1.default.join(clientDistPath, 'index.html'));
});
const PORT = Number(process.env.PORT) || 3001;
async function bootstrap() {
    await database_js_1.DBService.init();
    await aviatorRoom.start();
    server.listen(PORT, '0.0.0.0', () => {
        console.log(`=======================================================`);
        console.log(`🚀 Edil Bet (ዕድል ቤት) Server running on port ${PORT}`);
        console.log(`🗄️  Database Backend: ${(0, database_js_1.isPostgresBackend)() ? 'PostgreSQL 17' : 'JSON File Store'}`);
        console.log(`✈️ Aviator Real-Time Engine Active`);
        console.log(`🎱 Fast Keno & Casino Games Active`);
        console.log(`💳 Telebirr & CBE Cashier Ready`);
        console.log(`=======================================================`);
    });
}
bootstrap().catch((err) => {
    console.error('❌ Fatal startup error:', err.message);
    process.exit(1);
});
const shutdown = async () => {
    await (0, pgPool_js_1.closePool)().catch(() => { });
    process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
