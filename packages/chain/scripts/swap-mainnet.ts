/**
 * Celo mainnet: swap a little CELO for USDT from the user's own account (Uniswap v3, one hop), tagged.
 * Quotes every fee tier on QuoterV2, takes the best, and sets a 3% minimum-out guard. Plan only by default.
 * The user's key (USER_PRIVATE_KEY) is read from .env.celoSepolia.keys, as in fund-mainnet.ts (never printed).
 *
 *   FACEPRINT_CHAIN=celo pnpm --filter @faceprint/chain swap:mainnet -- --celo=0.5                                  # quote (dry run)
 *   FACEPRINT_CHAIN=celo FACEPRINT_MAINNET=confirm pnpm --filter @faceprint/chain swap:mainnet -- --celo=0.5 --send
 */
import { readFileSync } from "node:fs";
import { erc20Abi, formatEther, formatUnits, parseAbi, parseEther, type Address } from "viem";
import { publicClientFor, walletFromEnv } from "../src/chains.js";
import { getAttributionCode, writeTagged } from "../src/tagged.js";
import { ROOT, confirmTagged, loadEnv } from "./lib.js";

const name = loadEnv();
if (name !== "celo") throw new Error("swap-mainnet.ts is for Celo mainnet (FACEPRINT_CHAIN=celo)");
getAttributionCode();
const send = process.argv.includes("--send");
const amountIn = parseEther(process.argv.find((a) => a.startsWith("--celo="))?.slice(7) ?? "0.5");
if (amountIn > parseEther("2")) throw new Error("refusing to swap more than 2 CELO");

if (!process.env.USER_PRIVATE_KEY) {
  const line = readFileSync(new URL(".env.celoSepolia.keys", ROOT), "utf8").split("\n").find((l) => l.startsWith("USER_PRIVATE_KEY="));
  if (!line) throw new Error("USER_PRIVATE_KEY not found in .env.celoSepolia.keys");
  process.env.USER_PRIVATE_KEY = line.slice("USER_PRIVATE_KEY=".length).trim();
}

// Uniswap v3 on Celo (code checked on-chain before use)
const CELO: Address = "0x471EcE3750Da237f93B8E339c536989b8978a438"; // CELO's ERC-20 interface
const USDT: Address = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const QUOTER: Address = "0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8"; // QuoterV2
const ROUTER: Address = "0x5615CDAb10dc425a742d643d949a7F474C01abc4"; // SwapRouter02
const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
]);

const pub = publicClientFor(name);
const wallet = walletFromEnv("USER_PRIVATE_KEY", name);
const me = wallet.account.address;

const quotes: { fee: number; out: bigint }[] = [];
for (const fee of [100, 500, 3000, 10000]) {
  try {
    const { result } = await pub.simulateContract({ address: QUOTER, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ tokenIn: CELO, tokenOut: USDT, amountIn, fee, sqrtPriceLimitX96: 0n }] });
    quotes.push({ fee, out: result[0] });
  } catch { /* no pool at this tier */ }
}
if (!quotes.length) throw new Error("no CELO/USDT Uniswap v3 pool answered a quote");
const best = quotes.sort((a, b) => (b.out > a.out ? 1 : -1))[0]!;
const minOut = (best.out * 97n) / 100n;
const [celoBal, usdtBal] = await Promise.all([pub.getBalance({ address: me }), pub.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [me] })]);
console.log(JSON.stringify({
  from: me, sell: `${formatEther(amountIn)} CELO`, quotes: quotes.map((q) => ({ feeTier: q.fee, usdt: formatUnits(q.out, 6) })),
  best: { feeTier: best.fee, usdt: formatUnits(best.out, 6), minOut3pct: formatUnits(minOut, 6), usdtPerCelo: Number(formatUnits(best.out, 6)) / Number(formatEther(amountIn)) },
  balances: { celo: formatEther(celoBal), usdt: formatUnits(usdtBal, 6) }, txs: ["CELO.approve(SwapRouter02, amount)", "SwapRouter02.exactInputSingle"],
}, null, 2));
if (!send) { console.log("Dry run. Re-run with FACEPRINT_MAINNET=confirm … --send."); process.exit(0); }
if (celoBal < amountIn + parseEther("0.05")) throw new Error("too little CELO");

await confirmTagged(name, await writeTagged(wallet, { address: CELO, abi: erc20Abi, functionName: "approve", args: [ROUTER, amountIn] }));
await confirmTagged(name, await writeTagged(wallet, {
  address: ROUTER, abi: routerAbi, functionName: "exactInputSingle",
  args: [{ tokenIn: CELO, tokenOut: USDT, fee: best.fee, recipient: me, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }],
}));
const after = await pub.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [me] });
console.log(`swapped: USDT ${formatUnits(usdtBal, 6)} → ${formatUnits(after, 6)}`);
