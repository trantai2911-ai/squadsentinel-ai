/**
 * Live Solana Mainnet JSON-RPC client with primary/fallback failover and
 * multi-account SPL aggregation per mint.
 */

import { WSOL_MINT, resolveTokenMeta } from './tokens.mjs';

export const SOLANA_RPC_ENDPOINTS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com'
];

const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

async function callSolanaRpc(method, params = [], endpoints = SOLANA_RPC_ENDPOINTS) {
  let lastErr;
  for (const endpoint of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) {
        lastErr = new Error(`RPC ${endpoint} HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      if (data.error) {
        lastErr = new Error(`RPC ${endpoint} error: ${data.error.message}`);
        continue;
      }
      return { endpoint, result: data.result };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`All Solana RPC endpoints failed for ${method}`);
}

export function isValidSolanaAddress(address) {
  return typeof address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.trim());
}

/**
 * Inspects a live Solana Mainnet vault, aggregates duplicate SPL token accounts
 * sharing the same mint, and anchors results to live slot & epoch telemetry.
 */
export async function fetchVaultHoldings(vaultAddress) {
  const cleanAddr = String(vaultAddress || '').trim();
  if (!isValidSolanaAddress(cleanAddr)) {
    throw new Error(`Invalid Solana vault address: "${cleanAddr}"`);
  }

  const [epochRes, balanceRes, splRes] = await Promise.all([
    callSolanaRpc('getEpochInfo', []),
    callSolanaRpc('getBalance', [cleanAddr]),
    callSolanaRpc('getTokenAccountsByOwner', [
      cleanAddr,
      { programId: SPL_TOKEN_PROGRAM },
      { encoding: 'jsonParsed' }
    ])
  ]);

  const epochInfo = epochRes.result || {};
  const slot = Number(epochInfo.absoluteSlot || 0);
  const epoch = Number(epochInfo.epoch || 0);
  const slotsInEpoch = Number(epochInfo.slotsInEpoch || 432000);
  const slotIndex = Number(epochInfo.slotIndex || 0);
  const epochProgressPct = Number(((slotIndex / slotsInEpoch) * 100).toFixed(2));

  const aggregated = new Map();
  const nativeSol = Number(balanceRes.result?.value || 0) / 1e9;
  if (nativeSol > 0) {
    const meta = resolveTokenMeta(WSOL_MINT);
    aggregated.set(WSOL_MINT, {
      mint: WSOL_MINT,
      symbol: meta.symbol,
      name: meta.name,
      isStablecoin: false,
      isSolCorrelated: true,
      amount: nativeSol,
      accountCount: 1
    });
  }

  const tokenAccounts = splRes.result?.value || [];
  for (const acc of tokenAccounts) {
    const info = acc?.account?.data?.parsed?.info;
    const mint = info?.mint;
    const amt = Number(info?.tokenAmount?.uiAmount || 0);
    if (!mint || !Number.isFinite(amt) || amt <= 0) continue;

    const meta = resolveTokenMeta(mint);
    const existing = aggregated.get(mint);
    if (existing) {
      existing.amount += amt;
      existing.accountCount += 1;
    } else {
      aggregated.set(mint, {
        mint,
        symbol: meta.symbol,
        name: meta.name,
        isStablecoin: meta.isStablecoin,
        isSolCorrelated: meta.isSolCorrelated,
        amount: amt,
        accountCount: 1
      });
    }
  }

  const holdings = [...aggregated.values()].map((item) => ({
    ...item,
    amount: Number(item.amount.toFixed(6))
  }));

  return {
    vaultAddress: cleanAddr,
    rpcEndpoint: epochRes.endpoint,
    slot,
    epoch,
    epochProgressPct,
    fetchedAt: new Date().toISOString(),
    rawTokenAccountCount: tokenAccounts.length,
    holdings
  };
}
