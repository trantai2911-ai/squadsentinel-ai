/**
 * Live CoinGecko + GeckoTerminal Solana market & pool liquidity client.
 * Uses 1 batched token-price request + sequential pool-depth lookups (350ms gap),
 * exponential backoff on HTTP 429, and optional 90s browser localStorage cache.
 */

import { TOKEN_REGISTRY, USDC_MINT } from './tokens.mjs';

const CG_PUBLIC = 'https://api.coingecko.com/api/v3';
const CG_PRO = 'https://pro-api.coingecko.com/api/v3';
const GT_BASE = 'https://api.geckoterminal.com/api/v2';
const CACHE_TTL_MS = 90_000;
const PRICE_BATCH_SIZE = 25;
const MAX_MINTS_TO_PRICE = 25;

const memoryCache = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBrowserCache(key) {
  const mem = memoryCache.get(key);
  if (mem && Date.now() - mem.ts <= CACHE_TTL_MS) {
    return mem.data;
  }
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`sqsentinel:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Date.now() - parsed.ts > CACHE_TTL_MS) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeBrowserCache(key, data) {
  memoryCache.set(key, { ts: Date.now(), data });
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(`sqsentinel:${key}`, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // Ignore storage quota errors in restricted embeds.
  }
}

async function fetchJsonWithRetry(url, headers = {}, retries = 4) {
  let delayMs = 2000;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      clearTimeout(timer);
      if (res.status === 429 && attempt < retries) {
        await sleep(delayMs);
        delayMs *= 1.8;
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      if (attempt >= retries) throw err;
      await sleep(delayMs);
      delayMs *= 1.8;
    }
  }
}

/**
 * Fetches USD price + 24h % change for Solana SPL mints in URL-safe chunks (<=25 mints/call),
 * prioritizing known treasury/ecosystem tokens first to prevent HTTP 414 on dust-heavy vaults.
 */
export async function fetchBatchedPrices(mints, options = {}) {
  const uniqueRaw = [...new Set(mints.filter(Boolean))];
  if (!uniqueRaw.length) {
    return { prices: {}, source: 'none', endpoint: 'none', fetchedAt: new Date().toISOString() };
  }

  const prioritized = [
    ...uniqueRaw.filter((m) => Boolean(TOKEN_REGISTRY[m])),
    ...uniqueRaw.filter((m) => !TOKEN_REGISTRY[m])
  ].slice(0, MAX_MINTS_TO_PRICE);

  const cacheKey = `prices:${prioritized.slice().sort().join(',').slice(0, 120)}:${prioritized.length}`;
  const cached = !options.bypassCache ? readBrowserCache(cacheKey) : null;
  if (cached) return cached;

  const apiKey = String(options.apiKey || '').trim();
  const base = apiKey ? CG_PRO : CG_PUBLIC;
  const cgHeaders = apiKey ? { 'x-cg-pro-api-key': apiKey } : {};
  const prices = {};
  let sourceLabel = apiKey ? 'CoinGecko Pro /simple/token_price/solana' : 'CoinGecko /simple/token_price/solana';
  let endpointUsed = `${base}/simple/token_price/solana`;

  for (let i = 0; i < prioritized.length; i += PRICE_BATCH_SIZE) {
    const chunk = prioritized.slice(i, i + PRICE_BATCH_SIZE);
    const joined = chunk.join(',');
    const cgUrl = `${base}/simple/token_price/solana?contract_addresses=${encodeURIComponent(joined)}&vs_currencies=usd&include_24hr_change=true`;

    try {
      // Fail over fast on public CoinGecko 429; preserve retries when user provides a Pro key.
      const cgData = await fetchJsonWithRetry(cgUrl, cgHeaders, apiKey ? 3 : 1);
      for (const mint of chunk) {
        const row = cgData[mint] || cgData[mint.toLowerCase()];
        if (row && Number.isFinite(Number(row.usd))) {
          prices[mint] = {
            usd: Number(row.usd),
            change24hPct: Number(row.usd_24h_change ?? 0)
          };
        }
      }
      if (i === 0) endpointUsed = cgUrl;
    } catch {
      const gtUrl = `${GT_BASE}/simple/networks/solana/token_price/${encodeURIComponent(joined)}`;
      const gtData = await fetchJsonWithRetry(gtUrl, {});
      const map = gtData?.data?.attributes?.token_prices || {};
      for (const mint of chunk) {
        const usd = Number(map[mint]);
        if (Number.isFinite(usd) && usd > 0) {
          prices[mint] = { usd, change24hPct: 0 };
        }
      }
      sourceLabel = 'GeckoTerminal /simple/networks/solana/token_price';
      if (i === 0) endpointUsed = gtUrl;
    }

    if (i + PRICE_BATCH_SIZE < prioritized.length) {
      await sleep(250);
    }
  }

  const result = {
    prices,
    source: sourceLabel,
    endpoint: endpointUsed.replace(apiKey || '__NONE__', '***'),
    fetchedAt: new Date().toISOString()
  };
  writeBrowserCache(cacheKey, result);
  return result;
}

/**
 * Fetches the deepest legitimate Solana DEX liquidity pool for a single token mint
 * so rebalance tranche sizing respects real onchain reserve depth.
 */
export async function fetchDeepestSolanaPool(mint, options = {}) {
  const cacheKey = `pool:${mint}`;
  const cached = !options.bypassCache ? readBrowserCache(cacheKey) : null;
  if (cached) return cached;

  const url = `${GT_BASE}/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`;
  const payload = await fetchJsonWithRetry(url, {}, 3);
  const pools = Array.isArray(payload?.data) ? payload.data : [];

  const normalized = pools
    .map((item) => {
      const attr = item.attributes || {};
      const rel = item.relationships || {};
      const reserveUsd = Number(attr.reserve_in_usd || 0);
      const volume24hUsd = Number(attr.volume_usd?.h24 || 0);
      const dex = rel.dex?.data?.id || 'solana-dex';
      return {
        poolAddress: attr.address || '',
        pairName: attr.name || 'SOL Pool',
        dex,
        reserveUsd,
        volume24hUsd,
        priceUsd: Number(attr.base_token_price_usd || 0),
        isUsdcPair:
          /\bUSDC\b/i.test(String(attr.name || '')) ||
          rel.quote_token?.data?.id === `solana_${USDC_MINT}` ||
          rel.base_token?.data?.id === `solana_${USDC_MINT}`,
        sourceUrl: url
      };
    })
    .filter((p) => {
      if (!Number.isFinite(p.reserveUsd) || p.reserveUsd <= 0 || p.reserveUsd >= 50_000_000_000) return false;
      // Reject spoofed/dead TVL-anomaly pools (multi-million reported TVL with near-zero 24h turnover)
      if (p.reserveUsd > 10_000_000 && p.volume24hUsd < p.reserveUsd * 0.001) return false;
      return true;
    });

  const usdcCandidates = normalized.filter((p) => p.isUsdcPair && p.reserveUsd >= 50_000);
  const ranked = usdcCandidates.length > 0 ? usdcCandidates : normalized;
  ranked.sort((a, b) => b.reserveUsd - a.reserveUsd);

  const best = ranked[0] || {
    poolAddress: 'unavailable',
    pairName: 'No indexed pool',
    dex: 'unknown',
    reserveUsd: 0,
    volume24hUsd: 0,
    priceUsd: 0,
    isUsdcPair: false,
    sourceUrl: url
  };

  writeBrowserCache(cacheKey, best);
  return best;
}

/**
 * Sequentially resolves deepest pool liquidity for target overweight tokens with 350ms gap
 * to avoid burst HTTP 429 rate-limits.
 */
export async function fetchPoolsSequentially(mints, options = {}) {
  const unique = [...new Set(mints.filter(Boolean))];
  const poolsByMint = {};
  for (let i = 0; i < unique.length; i += 1) {
    const mint = unique[i];
    try {
      poolsByMint[mint] = await fetchDeepestSolanaPool(mint, options);
    } catch (err) {
      poolsByMint[mint] = {
        poolAddress: 'error',
        pairName: `Lookup failed (${err.message})`,
        dex: 'unknown',
        reserveUsd: 0,
        volume24hUsd: 0,
        sourceUrl: `${GT_BASE}/networks/solana/tokens/${mint}/pools?page=1`
      };
    }
    if (i < unique.length - 1) {
      await sleep(350);
    }
  }
  return poolsByMint;
}
