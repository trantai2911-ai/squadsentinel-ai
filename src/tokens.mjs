/**
 * Curated registry of major Solana Mainnet SPL mints and verified public preset vaults.
 */

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export const TOKEN_REGISTRY = {
  [WSOL_MINT]: { symbol: 'SOL', name: 'Wrapped SOL', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'solana' },
  [USDC_MINT]: { symbol: 'USDC', name: 'USD Coin', isStablecoin: true, isSolCorrelated: false, coingeckoId: 'usd-coin' },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', name: 'Tether USD', isStablecoin: true, isSolCorrelated: false, coingeckoId: 'tether' },
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: { symbol: 'USDY', name: 'Ondo US Dollar Yield', isStablecoin: true, isSolCorrelated: false, coingeckoId: 'ondo-us-dollar-yield' },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: 'JUP', name: 'Jupiter', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'jupiter-exchange-solana' },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: 'JitoSOL', name: 'Jito Staked SOL', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'jito-staked-sol' },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: 'mSOL', name: 'Marinade Staked SOL', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'msol' },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { symbol: 'BONK', name: 'Bonk', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'bonk' },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: { symbol: 'PYTH', name: 'Pyth Network', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'pyth-network' },
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: { symbol: 'RENDER', name: 'Render Token', isStablecoin: false, isSolCorrelated: false, coingeckoId: 'render-token' },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: { symbol: 'WIF', name: 'dogwifhat', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'dogwifcoin' },
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': { symbol: 'RAY', name: 'Raydium', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'raydium' },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: { symbol: 'ORCA', name: 'Orca', isStablecoin: false, isSolCorrelated: true, coingeckoId: 'orca' }
};

export const PRESET_VAULTS = [
  {
    id: 'multi_asset_overweight',
    address: 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS',
    label: 'Solana Multi-Asset Treasury — Live SOL Overweight',
    note: 'Live Mainnet address holding SOL, mSOL, BONK, RENDER, PYTH & USDC (triggers concentration & runway policy guardrails).'
  },
  {
    id: 'stablecoin_pass_control',
    address: '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9',
    label: 'Stablecoin-Heavy DAO Vault — Live PASS Control',
    note: 'Live Mainnet multi-account USDC/USDT vault demonstrating SPL account aggregation and passing policy checks.'
  },
  {
    id: 'seed_startup_micro',
    address: '2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S',
    label: 'Seed Startup Micro-Vault — Live SOL Concentration',
    note: 'Live Mainnet lightweight vault holding SOL + USDC + USDT.'
  }
];

export function resolveTokenMeta(mint) {
  return (
    TOKEN_REGISTRY[mint] || {
      symbol: `${mint.slice(0, 4)}..${mint.slice(-4)}`,
      name: 'Unknown SPL Token',
      isStablecoin: false,
      isSolCorrelated: false,
      coingeckoId: null
    }
  );
}
