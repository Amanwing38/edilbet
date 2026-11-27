import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { Server as SocketIOServer } from 'socket.io';
import { WalletService } from './services/walletService.js';
import { UserService } from './services/userService.js';
import { KenoEngine } from './games/kenoEngine.js';
import { ProvablyFair } from './games/provablyFair.js';
import { AviatorRoom } from './games/aviatorRoom.js';
import { PromotionService } from './services/promotionService.js';
import { AffiliateService } from './services/affiliateService.js';
import { DBService, isPostgresBackend } from './db/database.js';
import { PgDBService } from './db/pgDatabase.js';
import { closePool } from './db/pgPool.js';
import { launchBot, notifyAdminNewDeposit, notifyAdminNewWithdrawal, registerSocketEmitter } from './bot.js';

process.on('uncaughtException', (err) => {
  console.error('Server Uncaught Exception (recovering):', err.message);
});
process.on('unhandledRejection', (reason: any) => {
  console.error('Server Unhandled Rejection (recovering):', reason?.message || reason);
});

const dockerPath = path.resolve(process.cwd(), 'client/dist');
const localPath = path.resolve(process.cwd(), '../client/dist');
const clientDistPath = fs.existsSync(dockerPath) ? dockerPath : localPath;

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(cors());
app.use(express.json());
app.use(express.static(clientDistPath));

// Initialize Aviator Real-time Engine (started after DBService.init())
const aviatorRoom = new AviatorRoom(io);

// Launch Telegram Bot (@EdilBet_bot) with Auto-Restart Polling (single-instance guard)
const BOT_TOKEN = process.env.BOT_TOKEN?.trim();
const BOT_POLLING_ENABLED = (process.env.BOT_POLLING_ENABLED || 'true').toLowerCase() !== 'false';
if (BOT_TOKEN && BOT_POLLING_ENABLED) {
  launchBot(BOT_TOKEN, process.env.WEBAPP_URL || 'https://edilbet-tf82.onrender.com');
  registerSocketEmitter((userId, wallet) => {
    io.emit('wallet_updated', { userId, wallet });
  });
} else if (!BOT_TOKEN) {
  console.warn('⚠️ BOT_TOKEN is not defined in environment variables. Bot launch skipped.');
} else {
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
          if (!res.ok) console.warn(`Keep-alive ping to ${url} returned ${res.status}`);
        })
        .catch(() => {});
    });
  }, 3 * 60 * 1000);
}

// Helper to get active user ID from request
function getUserId(req: express.Request): string {
  const headerId = req.headers['x-user-id'] as string;
  const queryId = req.query.userId as string;
  const bodyId = req.body?.userId as string;
  return headerId || queryId || bodyId || 'EB-741891';
}

// ------------------------------------
// REST API ROUTES
// ------------------------------------

app.get('/api/health', async (req, res) => {
  const db = await DBService.checkHealth();
  res.status(db.ok ? 200 : 503).json({
    status: db.ok ? 'ok' : 'degraded',
    brand: 'Edil Bet (ዕድል ቤት)',
    db,
    time: new Date().toISOString()
  });
});

app.get('/api/health/db', async (req, res) => {
  const db = await DBService.checkHealth();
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

    const { user, wallet, isNew } = await UserService.getOrCreateUser({
      telegramId: tgIdNum,
      username: username || 'Player',
      firstName: firstName || 'Player',
      referredBy,
      authSource: 'TELEGRAM_MINIAPP'
    });

    res.json({ success: true, user, wallet, isNew });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// User & Wallet
app.get('/api/user/me', async (req, res) => {
  const userId = getUserId(req);
  const user = (await UserService.getUserById(userId)) || {
    id: userId,
    telegramId: 8148611275,
    username: 'DriveAddis',
    firstName: 'DriveAddis',
    role: 'admin',
    language: 'am'
  };
  const wallet = await WalletService.getOrCreateWallet(userId);
  res.json({ user, wallet });
});

app.get('/api/wallet', async (req, res) => {
  const userId = getUserId(req);
  const wallet = await WalletService.getOrCreateWallet(userId);
  const transactions = await WalletService.getUserTransactions(userId);
  res.json({
    wallet,
    transactions,
    limits: {
      minDeposit: WalletService.MIN_DEPOSIT,
      maxDeposit: WalletService.MAX_DEPOSIT,
      minWithdrawal: WalletService.MIN_WITHDRAWAL,
      maxWithdrawal: WalletService.MAX_WITHDRAWAL,
      dailyWithdrawalLimit: WalletService.DAILY_WITHDRAWAL_LIMIT,
      telebirrRecipient: WalletService.TELEBIRR_RECIPIENT,
      cbeRecipient: WalletService.CBE_RECIPIENT
    }
  });
});

// Deposit Orders
app.post('/api/wallet/deposit', async (req, res) => {
  try {
    const userId = getUserId(req);
    const { amount, paymentMethod, senderPhone, username } = req.body;
    const order = await WalletService.createDepositOrder({
      userId,
      username: username || 'Player',
      amount: Number(amount),
      paymentMethod: paymentMethod || 'TELEBIRR',
      senderPhone: senderPhone || '0938749239'
    });
    res.json({ success: true, order });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/wallet/deposit/confirm', async (req, res) => {
  try {
    const { orderId, referenceCode } = req.body;
    const { order, wallet } = await WalletService.submitDepositProof(orderId, referenceCode);
    notifyAdminNewDeposit(order);
    res.json({ success: true, order, wallet, message: 'Deposit proof submitted! Pending admin verification.' });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Withdrawals
app.post('/api/wallet/withdraw', async (req, res) => {
  try {
    const userId = getUserId(req);
    const { amount, paymentMethod, phone, cbeAccount, accountHolderName, username } = req.body;
    const result = await WalletService.requestWithdrawal({
      userId,
      username: username || 'Player',
      amount: Number(amount),
      paymentMethod: paymentMethod === 'CBE_BIRR' || paymentMethod === 'CBE_BANK' ? 'CBE_BIRR' : 'TELEBIRR',
      phone,
      cbeAccount,
      accountHolderName
    });
    io.emit('wallet_updated', { userId, wallet: result.wallet });
    notifyAdminNewWithdrawal(result.transaction);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Admin Cashier Endpoints
app.get('/api/admin/stats', async (req, res) => {
  res.json({ success: true, stats: await DBService.getPlatformStats() });
});

app.get('/api/admin/deposits', async (req, res) => {
  const pending = await WalletService.getPendingDeposits();
  res.json({ pending });
});

app.post('/api/admin/deposits/:id/approve', async (req, res) => {
  try {
    const result = await WalletService.approveDeposit(req.params.id, 'Admin');
    io.emit('wallet_updated', { userId: result.order.userId, wallet: result.wallet });
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/deposits/:id/reject', async (req, res) => {
  try {
    const { reason } = req.body;
    const rejected = await WalletService.rejectDeposit(req.params.id, reason, 'Admin');
    res.json({ success: true, order: rejected });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Fast Keno Game
app.post('/api/games/keno/play', async (req, res) => {
  try {
    const userId = getUserId(req);
    const { pickedNumbers, stake } = req.body;
    const stakeNum = Number(stake) || 10;

    const serverSeed = ProvablyFair.generateServerSeed();
    const serverSeedHash = ProvablyFair.hashSeed(serverSeed);
    const clientSeed = 'keno-client-seed';
    const drawnNumbers = ProvablyFair.generateKenoDraw(serverSeed, clientSeed, Date.now());
    const evalResult = KenoEngine.evaluate(pickedNumbers, drawnNumbers, stakeNum);

    let finalWallet;
    if (isPostgresBackend()) {
      const saved = await PgDBService.playKenoAtomic({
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
    } else {
      finalWallet = await WalletService.debitStake(userId, stakeNum, 'KENO_BET', `Keno Play (${pickedNumbers.length} numbers)`);
      if (evalResult.payout > 0) {
        finalWallet = await WalletService.creditWin(userId, evalResult.payout, 'KENO_WIN', `Keno Win (${evalResult.matchedCount} hits)`);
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
  } catch (err: any) {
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
    const activeDiff: 'low' | 'medium' | 'high' =
      diff === 'easy' || diff === 'low' ? 'low' : diff === 'hard' || diff === 'daredevil' || diff === 'high' ? 'high' : 'medium';

    // Cash out win
    if (isCashingOut) {
      const mult = Number(currentMultiplier) || 1.0;
      if (isPostgresBackend()) {
        const resPg = await PgDBService.cashoutChickenRoadAtomic({
          gameId,
          userId,
          fallbackMultiplier: mult
        });
        io.emit('wallet_updated', { userId, wallet: resPg.wallet });
        return res.json({ success: true, cashedOut: true, gameId: resPg.gameId, payout: resPg.payout, wallet: resPg.wallet });
      }
      const payout = parseFloat((stakeNum * mult).toFixed(2));
      const wallet = await WalletService.creditWin(userId, payout, 'CHICKEN_WIN', `Chicken Road Cashout @ ${mult}x`);
      io.emit('wallet_updated', { userId, wallet });
      return res.json({ success: true, cashedOut: true, payout, wallet });
    }

    // Initial game start: debit stake
    if (stepIndex === 0) {
      if (isPostgresBackend()) {
        const started = await PgDBService.startChickenRoadAtomic({ userId, difficulty: activeDiff, stake: stakeNum });
        io.emit('wallet_updated', { userId, wallet: started.wallet });
        return res.json({ success: true, started: true, gameId: started.gameId, wallet: started.wallet });
      }
      const wallet = await WalletService.debitStake(userId, stakeNum, 'CHICKEN_BET', `Chicken Road (${diff})`);
      io.emit('wallet_updated', { userId, wallet });
      return res.json({ success: true, started: true, wallet });
    }

    // 3 Difficulty tiers configuration
    const difficultyConfigs: Record<string, { survivalRate: number; multipliers: number[] }> = {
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

    if (isPostgresBackend()) {
      await PgDBService.stepChickenRoadAtomic({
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
  } catch (err: any) {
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
    } else if (reel1 === reel2 && reel2 === reel3) {
      multiplier = 10;
    } else if (reel1 === reel2 || reel2 === reel3 || reel1 === reel3) {
      multiplier = 1.5;
    }

    const payout = parseFloat((stakeNum * multiplier).toFixed(2));
    let finalWallet;

    if (isPostgresBackend()) {
      const spun = await PgDBService.spinSlotAtomic({
        userId,
        gameId: gameId || 'crazy-777',
        stake: stakeNum,
        reels: [reel1, reel2, reel3],
        multiplier,
        payout
      });
      finalWallet = spun.wallet;
    } else {
      finalWallet = await WalletService.debitStake(userId, stakeNum, 'SLOT_BET', `${gameId} Spin`);
      if (payout > 0) {
        finalWallet = await WalletService.creditWin(userId, payout, 'SLOT_WIN', `${gameId} Win`);
      }
    }

    res.json({
      success: true,
      reels: [reel1, reel2, reel3],
      multiplier,
      payout,
      wallet: finalWallet
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Promotions
app.get('/api/promotions', async (req, res) => {
  res.json({
    promotions: await PromotionService.getPromotions(),
    latestRain: await PromotionService.getLatestMoneyRain()
  });
});

app.post('/api/promotions/redeem', async (req, res) => {
  try {
    const userId = getUserId(req);
    const { code } = req.body;
    const result = await PromotionService.redeemCoupon(userId, code);
    const wallet = result.wallet || (await WalletService.getOrCreateWallet(userId));
    res.json({ success: true, ...result, wallet });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/promotions/claim-bonus', async (req, res) => {
  try {
    const userId = getUserId(req);
    const { amount, reason } = req.body;
    const bonusNum = Number(amount) || 10;
    const wallet = await WalletService.creditWin(userId, bonusNum, 'MONEY_RAIN', reason || 'Bonus Reward');
    io.emit('wallet_updated', { userId, wallet });
    res.json({ success: true, wallet });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.get('/api/promotions/money-rain', async (req, res) => {
  res.json(await PromotionService.getLatestMoneyRain());
});

app.post('/api/promotions/money-rain/trigger', async (req, res) => {
  const drop = await PromotionService.triggerMoneyRain(420, 21);
  io.emit('money_rain_drop', drop);
  res.json({ success: true, drop });
});

// Affiliate Dashboard
app.get('/api/affiliate', async (req, res) => {
  const userId = getUserId(req);
  const user = await UserService.getUserById(userId);
  const username = user?.username || 'Player';
  const profile = await AffiliateService.getOrCreateProfile(userId, username);
  const deepLink = AffiliateService.getDeepLink('@EdilBetET_bot', profile.affiliateCode);
  res.json({ profile, deepLink });
});

app.post('/api/affiliate/payout-number', async (req, res) => {
  try {
    const userId = getUserId(req);
    const { phone } = req.body;
    const updated = await AffiliateService.updatePayoutNumber(userId, phone);
    res.json({ success: true, profile: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/affiliate/withdraw', async (req, res) => {
  try {
    const userId = getUserId(req);
    const result = await AffiliateService.requestAffiliatePayout(userId);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ------------------------------------
// SOCKET.IO REAL-TIME EVENTS
// ------------------------------------

io.on('connection', (socket) => {
  socket.emit('aviator_state', aviatorRoom.getState());

  socket.on('aviator_place_bet', async (data: { userId?: string; username?: string; stake: number; autoCashout?: number; slot?: number }) => {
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

      const wallet = await WalletService.getOrCreateWallet(uId);
      socket.emit('wallet_updated', { userId: uId, wallet });
    } catch (err: any) {
      socket.emit('aviator_error', { message: err.message, slot: data.slot || 1 });
    }
  });

  socket.on('aviator_cancel_bet', async (data: { betId?: string; userId?: string; slot?: number }) => {
    try {
      const uId = data.userId || 'EB-741891';
      const bet = await aviatorRoom.cancelBet(data.betId || '', uId);
      socket.emit('aviator_bet_cancelled_success', { betId: bet.id, slot: data.slot || 1 });

      const wallet = await WalletService.getOrCreateWallet(uId);
      socket.emit('wallet_updated', { userId: uId, wallet });
    } catch (err: any) {
      socket.emit('aviator_error', { message: err.message, slot: data.slot || 1 });
    }
  });

  socket.on('aviator_cash_out', async (data: { betId: string; multiplier: number; userId?: string; slot?: number }) => {
    try {
      const uId = data.userId || 'EB-741891';
      const bet = await aviatorRoom.executeCashout(data.betId, data.multiplier, uId);
      socket.emit('aviator_cashout_success', { ...bet, slot: data.slot || 1 });

      const wallet = await WalletService.getOrCreateWallet(uId);
      socket.emit('wallet_updated', { userId: uId, wallet });
    } catch (err: any) {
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
  res.sendFile(path.join(clientDistPath, 'index.html'));
});

const PORT = Number(process.env.PORT) || 3001;

async function bootstrap() {
  await DBService.init();
  await aviatorRoom.start();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`=======================================================`);
    console.log(`🚀 Edil Bet (ዕድል ቤት) Server running on port ${PORT}`);
    console.log(`🗄️  Database Backend: ${isPostgresBackend() ? 'PostgreSQL 17' : 'JSON File Store'}`);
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
  await closePool().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
