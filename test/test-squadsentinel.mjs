/**
 * Automated test suite for SquadSentinel AI (policy math, TWAP tranche sizing,
 * grounded citations, Squads v4 schema, stdio MCP server, and live Mainnet/CoinGecko integration).
 */

import assert from 'node:assert/strict';
import { PRESET_VAULTS, WSOL_MINT, USDC_MINT } from '../src/tokens.mjs';
import { evaluateTreasuryPolicy, sizeRebalanceTranches } from '../src/policy.mjs';
import { runTreasuryAgent } from '../src/agent.mjs';
import { runMcpSmoke } from '../cli/squadsentinel.mjs';

const results = [];

async function runTest(name, fn) {
  const start = performance.now();
  await fn();
  const ms = (performance.now() - start).toFixed(1);
  results.push({ name, ms });
  console.log(`PASS [${ms}ms] ${name}`);
}

await runTest('1. Policy breach detection & PASS control math', async () => {
  const holdings = [
    { mint: WSOL_MINT, symbol: 'SOL', amount: 10000, isStablecoin: false, isSolCorrelated: true },
    { mint: USDC_MINT, symbol: 'USDC', amount: 150000, isStablecoin: true, isSolCorrelated: false }
  ];
  const prices = {
    [WSOL_MINT]: { usd: 85, change24hPct: -4.1 },
    [USDC_MINT]: { usd: 1, change24hPct: 0 }
  };

  const breachEval = evaluateTreasuryPolicy({
    holdings,
    prices,
    policy: { id: 'startup_runway_12m', monthlyBurnUsd: 50000, minRunwayMonths: 12, minStablecoinPct: 35, maxSingleTokenPct: 40 }
  });
  assert.equal(breachEval.status, 'REBALANCE_REQUIRED');
  const codes = breachEval.breaches.map((b) => b.code);
  assert.ok(codes.includes('RUNWAY_BELOW_MIN'));
  assert.ok(codes.includes('STABLECOIN_FLOOR_BREACH'));
  assert.ok(codes.includes('SINGLE_TOKEN_OVERWEIGHT'));
  assert.ok(breachEval.targetRebalanceSells[0].sellUsd > 400000);

  const passHoldings = [
    { mint: WSOL_MINT, symbol: 'SOL', amount: 1000, isStablecoin: false, isSolCorrelated: true },
    { mint: USDC_MINT, symbol: 'USDC', amount: 750000, isStablecoin: true, isSolCorrelated: false }
  ];
  const passEval = evaluateTreasuryPolicy({
    holdings: passHoldings,
    prices,
    policy: { id: 'startup_runway_12m', monthlyBurnUsd: 50000, minRunwayMonths: 12, minStablecoinPct: 35, maxSingleTokenPct: 40 }
  });
  assert.equal(passEval.status, 'COMPLIANT');
  assert.equal(passEval.breaches.length, 0);
});

await runTest('2. Pool-depth TWAP tranche splitting respects maxPoolImpactPct ceiling', async () => {
  const evaluation = {
    policy: { id: 'startup_runway_12m', monthlyBurnUsd: 65000, minRunwayMonths: 12, minStablecoinPct: 35, maxSingleTokenPct: 40, maxPoolImpactPct: 1.0, slippageBps: 50 },
    targetRebalanceSells: [
      { mint: WSOL_MINT, symbol: 'SOL', sellUsd: 250000, sellTokenAmount: 3846.15, effectivePriceUsd: 65 }
    ]
  };
  const poolsByMint = {
    [WSOL_MINT]: {
      poolAddress: 'MockPool1111111111111111111111111111111111',
      pairName: 'SOL / USDC',
      dex: 'raydium',
      reserveUsd: 10_000_000,
      volume24hUsd: 24_000_000,
      sourceUrl: 'https://api.geckoterminal.com/mock'
    }
  };

  const sized = sizeRebalanceTranches({ evaluation, poolsByMint });
  // 1% of $10M pool reserve = $100k cap per tranche -> $250k requires 3 TWAP tranches
  assert.equal(sized.tranches.length, 3);
  assert.equal(sized.totalRebalanceUsd, 250000);
  for (const tr of sized.tranches) {
    assert.ok(tr.amountUsd <= 100000, `Tranche $${tr.amountUsd} exceeded $100k 1% pool impact cap`);
  }
});

await runTest('3. Grounded citation ledger integrity ([E1..En] traceability)', async () => {
  const mockData = {
    vault: {
      vaultAddress: PRESET_VAULTS[0].address,
      rpcEndpoint: 'https://api.mainnet-beta.solana.com',
      slot: 477000123,
      epoch: 1104,
      epochProgressPct: 5.2,
      fetchedAt: '2026-12-03T13:55:00.000Z',
      rawTokenAccountCount: 4,
      holdings: [
        { mint: WSOL_MINT, symbol: 'SOL', name: 'Wrapped SOL', isStablecoin: false, isSolCorrelated: true, amount: 12000, accountCount: 1 },
        { mint: USDC_MINT, symbol: 'USDC', name: 'USD Coin', isStablecoin: true, isSolCorrelated: false, amount: 100000, accountCount: 2 }
      ]
    },
    priceData: {
      prices: { [WSOL_MINT]: { usd: 65, change24hPct: -2.1 }, [USDC_MINT]: { usd: 1, change24hPct: 0 } },
      source: 'Mock CoinGecko',
      endpoint: 'https://api.coingecko.com/mock',
      fetchedAt: '2026-12-03T13:55:00.000Z'
    },
    poolsByMint: {
      [WSOL_MINT]: { poolAddress: 'MockPool', pairName: 'SOL / USDC', dex: 'orca', reserveUsd: 20_000_000, volume24hUsd: 40_000_000, sourceUrl: 'https://api.geckoterminal.com/mock' }
    }
  };

  const out = await runTreasuryAgent({ vaultAddress: PRESET_VAULTS[0].address, mockData });
  const citedTags = [...new Set((out.governanceMemoMarkdown.match(/\[E\d+\]/g) || []).map((t) => t.slice(1, -1)))];
  assert.ok(citedTags.length >= 3);
  const ledgerIds = new Set(out.citations.map((c) => c.id));
  for (const tag of citedTags) {
    assert.ok(ledgerIds.has(tag), `Citation [${tag}] used in memo missing from ledger`);
  }
});

await runTest('4. Squads v4 proposal schema validation', async () => {
  const out = await runTreasuryAgent({
    vaultAddress: PRESET_VAULTS[2].address,
    mockData: {
      vault: {
        vaultAddress: PRESET_VAULTS[2].address,
        rpcEndpoint: 'https://api.mainnet-beta.solana.com',
        slot: 477000200,
        epoch: 1104,
        epochProgressPct: 5.5,
        fetchedAt: '2026-12-03T13:55:00.000Z',
        rawTokenAccountCount: 2,
        holdings: [
          { mint: WSOL_MINT, symbol: 'SOL', name: 'Wrapped SOL', isStablecoin: false, isSolCorrelated: true, amount: 5000, accountCount: 1 },
          { mint: USDC_MINT, symbol: 'USDC', name: 'USD Coin', isStablecoin: true, isSolCorrelated: false, amount: 10000, accountCount: 1 }
        ]
      },
      priceData: {
        prices: { [WSOL_MINT]: { usd: 65, change24hPct: 1.5 }, [USDC_MINT]: { usd: 1, change24hPct: 0 } },
        source: 'Mock',
        endpoint: 'mock',
        fetchedAt: '2026-12-03T13:55:00.000Z'
      },
      poolsByMint: {
        [WSOL_MINT]: { poolAddress: 'OrcaSolUsdc', pairName: 'SOL / USDC', dex: 'orca', reserveUsd: 15_000_000, sourceUrl: 'mock' }
      }
    }
  });
  const p = out.squadsProposal;
  assert.equal(p.schema, 'squads-v4-rebalance-proposal/1.0');
  assert.equal(p.anchoredEpoch, 1104);
  assert.ok(p.instructions.length >= 1);
  assert.equal(p.instructions[0].buyMint, USDC_MINT);
});

await runTest('5. Real stdio MCP server end-to-end handshake, tools/list (4 tools) & tools/call', async () => {
  const resps = await runMcpSmoke();
  assert.equal(resps[0].result.serverInfo.name, 'squadsentinel-mcp');
  const toolNames = resps[1].result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    'inspect_solana_treasury',
    'check_treasury_policy',
    'size_rebalance_tranches',
    'draft_squads_proposal'
  ]);
  const callPayload = JSON.parse(resps[2].result.content[0].text);
  assert.equal(callPayload.status, 'REBALANCE_REQUIRED');
});

await runTest('6. Live Solana Mainnet RPC + CoinGecko/GeckoTerminal integration audit', async () => {
  const live = await runTreasuryAgent({
    vaultAddress: PRESET_VAULTS[0].address,
    policy: 'startup_runway_12m'
  });
  assert.ok(live.vault.slot > 400_000_000, `Unexpected Solana slot ${live.vault.slot}`);
  assert.ok(live.evaluation.totalNavUsd > 100_000, `Unexpected NAV $${live.evaluation.totalNavUsd}`);
  assert.ok(live.citations.length >= 3);
  assert.ok(live.toolTrace.length === 4);
});

console.log(`\nALL ${results.length}/${results.length} SQUADSENTINEL TESTS PASSED!`);
