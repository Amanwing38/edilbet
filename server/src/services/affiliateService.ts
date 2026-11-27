import { AffiliateProfile } from '../types.js';
import { isPostgresBackend } from '../db/database.js';
import { PgDBService } from '../db/pgDatabase.js';

export class AffiliateService {
  private static profiles: Map<string, AffiliateProfile> = new Map();

  static async getOrCreateProfile(userId: string, username: string): Promise<AffiliateProfile> {
    if (isPostgresBackend()) {
      return PgDBService.getOrCreateAffiliateProfile(userId);
    }

    let profile = this.profiles.get(userId);
    if (!profile) {
      const affiliateCode = `AFF-${Math.floor(100000 + Math.random() * 900000)}`;
      profile = {
        id: `aff-${Date.now()}`,
        userId,
        affiliateCode,
        revSharePercentage: 10.0,
        totalEarnings: 0.0,
        availableBalance: 0.0,
        onHoldBalance: 0.0,
        telebirrPayoutNumber: '0938749239',
        activePlayersCount: 1,
        minPayoutThreshold: 500.0,
        minActivePlayersRequired: 3,
        referredPlayers: [
          {
            userId: 'user-driveaddis',
            username: username || 'DriveAddis',
            joinedAt: new Date().toLocaleDateString('en-US'),
            totalDeposited: 1500,
            activeThisWeek: true,
          },
        ],
      };
      this.profiles.set(userId, profile);
    }
    return profile;
  }

  static getDeepLink(botUsername: string, affiliateCode: string): string {
    const cleanBot = botUsername.replace('@', '');
    return `https://t.me/${cleanBot}?startapp=ref_${affiliateCode}`;
  }

  static async updatePayoutNumber(userId: string, phoneNumber: string): Promise<AffiliateProfile> {
    if (isPostgresBackend()) {
      return PgDBService.updateAffiliatePayoutNumber(userId, phoneNumber);
    }

    const profile = this.profiles.get(userId);
    if (!profile) {
      throw new Error('Affiliate profile not found.');
    }
    profile.telebirrPayoutNumber = phoneNumber.trim();
    return profile;
  }

  static async requestAffiliatePayout(userId: string): Promise<{ amount: number; message: string }> {
    if (isPostgresBackend()) {
      return PgDBService.requestAffiliatePayout(userId);
    }

    const profile = this.profiles.get(userId);
    if (!profile) {
      throw new Error('Affiliate profile not found.');
    }
    if (profile.availableBalance < profile.minPayoutThreshold) {
      throw new Error(`Minimum payout threshold is ${profile.minPayoutThreshold} ETB. Your available balance is ${profile.availableBalance} ETB.`);
    }
    if (profile.activePlayersCount < profile.minActivePlayersRequired) {
      throw new Error(`You must maintain at least ${profile.minActivePlayersRequired} active players in the current payout cycle. Currently: ${profile.activePlayersCount}`);
    }

    const amount = profile.availableBalance;
    profile.availableBalance = 0;
    return {
      amount,
      message: `Affiliate payout request of ${amount} ETB successfully submitted for Telebirr number ${profile.telebirrPayoutNumber}.`,
    };
  }
}
