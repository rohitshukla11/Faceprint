/**
 * Celo Sepolia only. Moves what is left in the retired extra user wallets
 * (see RETIRED_KEYS in gen-keys.ts) to the user's account: USDC first, then
 * CELO minus gas. Tagged like every other send.
 *
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain sweep:retired            # plan
 *   FACEPRINT_CHAIN=celoSepolia pnpm --filter @faceprint/chain sweep:retired -- --send  # send
 */
import { erc20Abi, formatEther, formatUnits } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { NETWORKS } from "../src/networks.js";
import { sendTagged, tagData, writeTagged } from "../src/tagged.js";
import { RETIRED_KEYS } from "./gen-keys-roles.js";
import { addressOf, confirmTagged, loadEnv } from "./lib.js";

const name = loadEnv();
if (name !== "celoSepolia") throw new Error("sweep runs on Celo Sepolia only");
const send = process.argv.includes("--send");
const pub = publicClientFor(name);
const token = NETWORKS[name].token;
const to = addressOf("USER_PRIVATE_KEY");
async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) { if (i >= 20) throw e; await new Promise((r) => setTimeout(r, 1500)); }
  }
}

for (const keyVar of Object.keys(RETIRED_KEYS)) {
  if (!process.env[keyVar]) continue;
  const from = walletFromEnv(keyVar, name);
  const addr = from.account.address;
  const usdc = await pub.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
  let atBlock: bigint | undefined;
  if (usdc > 0n) {
    console.log(`${keyVar} ${addr}: ${formatUnits(usdc, token.decimals)} ${token.symbol} → ${to}`);
    if (send) {
      const { receipt } = await confirmTagged(name, await writeTagged(from, { address: token.address, abi: erc20Abi, functionName: "transfer", args: [to, usdc] }));
      atBlock = receipt.blockNumber; // read CELO after the USDC transfer's gas, not from a lagging node
    }
  }
  const bal = await retry(() => pub.getBalance({ address: addr, blockNumber: atBlock }));
  const fees = await pub.estimateFeesPerGas();
  const gas = await pub.estimateGas({ account: addr, to, value: 1n, data: tagData("0x") });
  const reserve = (gas * fees.maxFeePerGas! * 12n) / 10n;
  const amount = bal > reserve ? bal - reserve : 0n;
  console.log(`${keyVar} ${addr}: ${formatEther(bal)} CELO, sweeping ${formatEther(amount)} → ${to}`);
  if (send && amount > 0n) await confirmTagged(name, await sendTagged(from, { to, value: amount, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas }));
}
if (!send) console.log("Plan only. Re-run with --send.");
