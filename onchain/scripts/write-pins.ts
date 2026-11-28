/**
 * Regenerates lib/deployment-generated.ts (the app's pins) from onchain/deployments/base-sepolia.json
 * and base-mainnet.json alone, for a record committed from another machine or restored after a
 * rollback. Sends nothing and needs no key.
 *
 * Run: npm run pins
 */
import { writeGeneratedPins } from "./_pins";

console.log(`wrote ${writeGeneratedPins()}`);
