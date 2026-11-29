import type { Config } from '../config.ts';
import { deriveHex } from '../lib/crypto.ts';

export interface Keys {
  phoneHash: string;
  phoneEnc: string;
  receiptMac: string;
}

export async function deriveKeys(config: Pick<Config, 'secret'>): Promise<Keys> {
  const [phoneHash, phoneEnc, receiptMac] = await Promise.all([
    deriveHex(config.secret, 'phone-hash'),
    deriveHex(config.secret, 'phone-enc'),
    deriveHex(config.secret, 'receipt-mac'),
  ]);
  return { phoneHash, phoneEnc, receiptMac };
}
