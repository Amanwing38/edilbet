"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AviatorRoom = void 0;
const uuid_1 = require("uuid");
const provablyFair_js_1 = require("./provablyFair.js");
const walletService_js_1 = require("../services/walletService.js");
const database_js_1 = require("../db/database.js");
const pgDatabase_js_1 = require("../db/pgDatabase.js");
class AviatorRoom {
    io;
    currentRound = null;
    currentBets = new Map();
    cashingOut = new Set();
    crashHistory = [1.24, 2.15, 1.03, 5.40, 1.82, 12.50, 1.15, 3.42, 1.01, 7.80, 2.90, 1.55];
    isRunning = false;
    roundCounter = 1042;
    constructor(io) {
        this.io = io;
    }
    async start() {
        if (this.isRunning)
            return;
        this.isRunning = true;
        if ((0, database_js_1.isPostgresBackend)()) {
            try {
                const recovery = await pgDatabase_js_1.PgDBService.recoverInterruptedAviatorRounds();
                this.roundCounter = recovery.lastRoundNumber;
                if (recovery.recentHistory.length > 0) {
                    this.crashHistory = recovery.recentHistory;
                }
                if (recovery.abortedRoundId) {
                    console.log(`♻️ Aviator recovered from restart: aborted round ${recovery.abortedRoundId}, refunded ${recovery.refundedBetsCount} active bet(s).`);
                }
            }
            catch (err) {
                console.error('⚠️ Aviator startup recovery error:', err.message);
            }
        }
        await this.initNextRound();
    }
    async initNextRound() {
        const serverSeed = provablyFair_js_1.ProvablyFair.generateServerSeed();
        const serverSeedHash = provablyFair_js_1.ProvablyFair.hashSeed(serverSeed);
        const clientSeed = '0000000000000000000412e8';
        let roundId = (0, uuid_1.v4)();
        let roundNumber = this.roundCounter + 1;
        let crashMultiplier = provablyFair_js_1.ProvablyFair.calculateCrashPoint(serverSeed, clientSeed, roundNumber);
        if ((0, database_js_1.isPostgresBackend)()) {
            try {
                const created = await pgDatabase_js_1.PgDBService.createAviatorRound({
                    serverSeed,
                    serverSeedHash,
                    clientSeed,
                    crashMultiplier,
                });
                roundId = created.id;
                roundNumber = created.roundNumber;
            }
            catch (err) {
                console.error('⚠️ Failed to persist new Aviator round:', err.message);
            }
        }
        this.roundCounter = roundNumber;
        this.currentBets.clear();
        this.cashingOut.clear();
        this.currentRound = {
            id: roundId,
            roundNumber,
            serverSeed,
            serverSeedHash,
            clientSeed,
            crashMultiplier,
            state: 'BETTING',
            currentMultiplier: 1.0,
            flightDurationMs: 0,
            bettingCountdownSec: 5,
            startedAt: Date.now(),
        };
        this.io.emit('aviator_state', {
            round: this.currentRound,
            history: this.crashHistory,
            bets: Array.from(this.currentBets.values()),
        });
        let remaining = 5;
        const countdownInterval = setInterval(() => {
            remaining--;
            if (this.currentRound) {
                this.currentRound.bettingCountdownSec = remaining;
            }
            this.io.emit('aviator_countdown', { seconds: remaining });
            if (remaining <= 0) {
                clearInterval(countdownInterval);
                void this.startFlight();
            }
        }, 1000);
    }
    async startFlight() {
        if (!this.currentRound)
            return;
        this.currentRound.state = 'FLYING';
        this.currentRound.startedAt = Date.now();
        if ((0, database_js_1.isPostgresBackend)()) {
            pgDatabase_js_1.PgDBService.updateAviatorRoundState(this.currentRound.id, 'FLYING').catch((err) => console.error('⚠️ Aviator round FLYING update error:', err.message));
        }
        this.io.emit('aviator_flight_start', {
            roundNumber: this.currentRound.roundNumber,
            serverSeedHash: this.currentRound.serverSeedHash,
        });
        const flightStartTime = Date.now();
        const tickInterval = 50;
        const timer = setInterval(() => {
            if (!this.currentRound || this.currentRound.state !== 'FLYING') {
                clearInterval(timer);
                return;
            }
            const elapsedMs = Date.now() - flightStartTime;
            const elapsedSec = elapsedMs / 1000;
            const mult = 1.0 + 0.06 * Math.pow(elapsedSec, 1.4);
            const currentMult = parseFloat(mult.toFixed(2));
            this.currentRound.currentMultiplier = currentMult;
            this.currentRound.flightDurationMs = elapsedMs;
            // Auto-cashout check with in-memory re-entrancy guard
            this.currentBets.forEach((bet) => {
                if (!bet.cashedOut && !this.cashingOut.has(bet.id) && bet.autoCashout && currentMult >= bet.autoCashout) {
                    void this.executeCashout(bet.id, bet.autoCashout).catch((err) => console.error('⚠️ Auto-cashout error:', err.message));
                }
            });
            this.io.emit('aviator_tick', {
                multiplier: currentMult,
                elapsedMs,
            });
            if (currentMult >= this.currentRound.crashMultiplier) {
                clearInterval(timer);
                void this.crashFlight(elapsedMs);
            }
        }, tickInterval);
    }
    async crashFlight(flightDurationMs = 0) {
        if (!this.currentRound)
            return;
        this.currentRound.state = 'CRASHED';
        this.currentRound.crashedAt = Date.now();
        const finalCrash = this.currentRound.crashMultiplier;
        this.crashHistory.unshift(finalCrash);
        if (this.crashHistory.length > 20) {
            this.crashHistory.pop();
        }
        this.currentBets.forEach((bet) => {
            if (!bet.cashedOut) {
                bet.isWon = false;
            }
        });
        if ((0, database_js_1.isPostgresBackend)()) {
            try {
                await pgDatabase_js_1.PgDBService.updateAviatorRoundState(this.currentRound.id, 'CRASHED', flightDurationMs);
                await pgDatabase_js_1.PgDBService.markAviatorRoundLostBets(this.currentRound.id);
            }
            catch (err) {
                console.error('⚠️ Aviator crash persistence error:', err.message);
            }
        }
        this.io.emit('aviator_crashed', {
            crashMultiplier: finalCrash,
            serverSeed: this.currentRound.serverSeed,
            history: this.crashHistory,
            bets: Array.from(this.currentBets.values()),
        });
        setTimeout(() => {
            void this.initNextRound();
        }, 3000);
    }
    async placeBet(params) {
        if (!this.currentRound || this.currentRound.state !== 'BETTING') {
            throw new Error('Bets can only be placed during the 5-second countdown.');
        }
        if (params.stake < 1) {
            throw new Error('Minimum bet is 1 ETB.');
        }
        let bet;
        if ((0, database_js_1.isPostgresBackend)()) {
            bet = await pgDatabase_js_1.PgDBService.placeAviatorBet({
                roundId: this.currentRound.id,
                roundNumber: this.currentRound.roundNumber,
                userId: params.userId,
                username: params.username,
                stake: params.stake,
                autoCashout: params.autoCashout,
                slot: params.slot,
            });
        }
        else {
            await walletService_js_1.WalletService.debitStake(params.userId, params.stake, 'AVIATOR_BET', `Aviator Round #${this.currentRound.roundNumber}`);
            bet = {
                id: (0, uuid_1.v4)(),
                roundId: this.currentRound.id,
                userId: params.userId,
                username: params.username,
                avatarLetter: (params.username || 'P').charAt(0).toUpperCase(),
                stake: params.stake,
                autoCashout: params.autoCashout,
                payout: 0,
                isWon: false,
                cashedOut: false,
            };
        }
        this.currentBets.set(bet.id, bet);
        this.io.emit('aviator_bet_placed', bet);
        return bet;
    }
    async cancelBet(betId, userId) {
        let bet = this.currentBets.get(betId);
        if (!bet && userId) {
            for (const b of this.currentBets.values()) {
                if (b.userId === userId && !b.cashedOut) {
                    bet = b;
                    break;
                }
            }
        }
        if (!bet) {
            throw new Error('Bet not found to cancel.');
        }
        if (this.currentRound?.state !== 'BETTING') {
            throw new Error('Bets can only be cancelled before takeoff.');
        }
        this.currentBets.delete(bet.id);
        if ((0, database_js_1.isPostgresBackend)()) {
            await pgDatabase_js_1.PgDBService.cancelAviatorBet(bet.id, userId);
        }
        else {
            await walletService_js_1.WalletService.creditWin(bet.userId, bet.stake, 'AVIATOR_REFUND', 'Aviator Bet Cancelled Refund');
        }
        this.io.emit('aviator_bet_cancelled', { id: bet.id, userId: bet.userId });
        return bet;
    }
    async executeCashout(betId, currentMult, userId) {
        let bet = this.currentBets.get(betId);
        if (!bet && userId) {
            for (const b of this.currentBets.values()) {
                if (b.userId === userId && !b.cashedOut) {
                    bet = b;
                    break;
                }
            }
        }
        if (!bet && (!betId || betId === 'active')) {
            for (const b of this.currentBets.values()) {
                if (!b.cashedOut) {
                    bet = b;
                    break;
                }
            }
        }
        if (!bet) {
            throw new Error('Bet not found.');
        }
        if (bet.cashedOut) {
            return bet;
        }
        if (this.cashingOut.has(bet.id)) {
            return bet;
        }
        if (!this.currentRound || this.currentRound.state !== 'FLYING') {
            throw new Error('Cannot cash out: round is not active.');
        }
        this.cashingOut.add(bet.id);
        try {
            const effectiveMult = parseFloat(Math.min(currentMult, this.currentRound.crashMultiplier).toFixed(2));
            const payout = parseFloat((bet.stake * effectiveMult).toFixed(2));
            if ((0, database_js_1.isPostgresBackend)()) {
                const settled = await pgDatabase_js_1.PgDBService.cashoutAviatorBet(bet.id, effectiveMult);
                bet.payout = settled.payout;
            }
            else {
                await walletService_js_1.WalletService.creditWin(bet.userId, payout, 'AVIATOR_WIN', `Aviator Cashout @ ${effectiveMult}x`);
                bet.payout = payout;
            }
            bet.cashedOut = true;
            bet.cashedOutAt = effectiveMult;
            bet.isWon = true;
            this.io.emit('aviator_bet_cashed_out', bet);
            return bet;
        }
        finally {
            this.cashingOut.delete(bet.id);
        }
    }
    getState() {
        return {
            round: this.currentRound,
            history: this.crashHistory,
            bets: Array.from(this.currentBets.values()),
        };
    }
}
exports.AviatorRoom = AviatorRoom;
