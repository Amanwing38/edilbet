import { Server as SocketIOServer } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { AviatorRound, AviatorBet } from '../types.js';
import { ProvablyFair } from './provablyFair.js';
import { WalletService } from '../services/walletService.js';
import { isPostgresBackend } from '../db/database.js';
import { PgDBService } from '../db/pgDatabase.js';

export class AviatorRoom {
  private io: SocketIOServer;
  private currentRound: AviatorRound | null = null;
  private currentBets: Map<string, AviatorBet> = new Map();
  private cashingOut: Set<string> = new Set();
  private crashHistory: number[] = [1.24, 2.15, 1.03, 5.40, 1.82, 12.50, 1.15, 3.42, 1.01, 7.80, 2.90, 1.55];
  private isRunning: boolean = false;
  private roundCounter: number = 1042;

  constructor(io: SocketIOServer) {
    this.io = io;
  }

  public async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    if (isPostgresBackend()) {
      try {
        const recovery = await PgDBService.recoverInterruptedAviatorRounds();
        this.roundCounter = recovery.lastRoundNumber;
        if (recovery.recentHistory.length > 0) {
          this.crashHistory = recovery.recentHistory;
        }
        if (recovery.abortedRoundId) {
          console.log(`♻️ Aviator recovered from restart: aborted round ${recovery.abortedRoundId}, refunded ${recovery.refundedBetsCount} active bet(s).`);
        }
      } catch (err: any) {
        console.error('⚠️ Aviator startup recovery error:', err.message);
      }
    }

    await this.initNextRound();
  }

  private async initNextRound(): Promise<void> {
    const serverSeed = ProvablyFair.generateServerSeed();
    const serverSeedHash = ProvablyFair.hashSeed(serverSeed);
    const clientSeed = '0000000000000000000412e8';

    let roundId = uuidv4();
    let roundNumber = this.roundCounter + 1;
    let crashMultiplier = ProvablyFair.calculateCrashPoint(serverSeed, clientSeed, roundNumber);

    if (isPostgresBackend()) {
      try {
        const created = await PgDBService.createAviatorRound({
          serverSeed,
          serverSeedHash,
          clientSeed,
          crashMultiplier,
        });
        roundId = created.id;
        roundNumber = created.roundNumber;
      } catch (err: any) {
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

  private async startFlight(): Promise<void> {
    if (!this.currentRound) return;
    this.currentRound.state = 'FLYING';
    this.currentRound.startedAt = Date.now();

    if (isPostgresBackend()) {
      PgDBService.updateAviatorRoundState(this.currentRound.id, 'FLYING').catch((err) =>
        console.error('⚠️ Aviator round FLYING update error:', err.message)
      );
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
          void this.executeCashout(bet.id, bet.autoCashout).catch((err) =>
            console.error('⚠️ Auto-cashout error:', err.message)
          );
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

  private async crashFlight(flightDurationMs = 0): Promise<void> {
    if (!this.currentRound) return;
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

    if (isPostgresBackend()) {
      try {
        await PgDBService.updateAviatorRoundState(this.currentRound.id, 'CRASHED', flightDurationMs);
        await PgDBService.markAviatorRoundLostBets(this.currentRound.id);
      } catch (err: any) {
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

  public async placeBet(params: {
    userId: string;
    username: string;
    stake: number;
    autoCashout?: number;
    slot?: number;
  }): Promise<AviatorBet> {
    if (!this.currentRound || this.currentRound.state !== 'BETTING') {
      throw new Error('Bets can only be placed during the 5-second countdown.');
    }

    if (params.stake < 1) {
      throw new Error('Minimum bet is 1 ETB.');
    }

    let bet: AviatorBet;
    if (isPostgresBackend()) {
      bet = await PgDBService.placeAviatorBet({
        roundId: this.currentRound.id,
        roundNumber: this.currentRound.roundNumber,
        userId: params.userId,
        username: params.username,
        stake: params.stake,
        autoCashout: params.autoCashout,
        slot: params.slot,
      });
    } else {
      await WalletService.debitStake(params.userId, params.stake, 'AVIATOR_BET', `Aviator Round #${this.currentRound.roundNumber}`);
      bet = {
        id: uuidv4(),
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

  public async cancelBet(betId: string, userId?: string): Promise<AviatorBet> {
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

    if (isPostgresBackend()) {
      await PgDBService.cancelAviatorBet(bet.id, userId);
    } else {
      await WalletService.creditWin(bet.userId, bet.stake, 'AVIATOR_REFUND', 'Aviator Bet Cancelled Refund');
    }

    this.io.emit('aviator_bet_cancelled', { id: bet.id, userId: bet.userId });
    return bet;
  }

  public async executeCashout(betId: string, currentMult: number, userId?: string): Promise<AviatorBet> {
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

      if (isPostgresBackend()) {
        const settled = await PgDBService.cashoutAviatorBet(bet.id, effectiveMult);
        bet.payout = settled.payout;
      } else {
        await WalletService.creditWin(bet.userId, payout, 'AVIATOR_WIN', `Aviator Cashout @ ${effectiveMult}x`);
        bet.payout = payout;
      }

      bet.cashedOut = true;
      bet.cashedOutAt = effectiveMult;
      bet.isWon = true;

      this.io.emit('aviator_bet_cashed_out', bet);
      return bet;
    } finally {
      this.cashingOut.delete(bet.id);
    }
  }

  public getState() {
    return {
      round: this.currentRound,
      history: this.crashHistory,
      bets: Array.from(this.currentBets.values()),
    };
  }
}
