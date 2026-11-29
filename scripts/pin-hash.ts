// Prints the PBKDF2 hash of the demo PIN for server/seed/demoPinHash.ts. Usage: node --import tsx scripts/pin-hash.ts
import { hashSecret } from '../server/lib/crypto.ts';
import { DEMO_PIN } from '../server/seed/seed.ts';

console.log(await hashSecret(DEMO_PIN));
