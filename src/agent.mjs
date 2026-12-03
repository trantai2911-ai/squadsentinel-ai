/**
 * Grounded Solana Treasury & Squads v4 Multisig Agent orchestrator.
 * Every numeric claim in the output memo maps deterministically to a numbered [E1..En] citation.
 */

import { fetchVaultHoldings } from './solana.mjs';
import { fetchBatchedPrices, fetchPoolsSequentially } from './coingecko.mjs';
import { evaluateTreasuryPolicy, normalizePolicy, sizeRebalanceTranches } from './policy.mjs';

function timedStep(tool, fn) {
  const start = Date.now();
  return Promise.resolve()
    .then(fn)
    .then((result) => ({
      ok: true,
      latencyMs: Math.max(1, Date.now() - start),
      tool,
      result
    }));
}

/**
 * Formats grounded markdown memo with verifiable inline citations [E1..En].
 */
export function buildGovernanceMemo({ vault, evaluation, rebalance, poolsByMint, citations }) {
  const { policy, solShockPct } = evaluation;
  const lines = [];

  lines.push(`# SquadSentinel Treasury Governance Memo — \`${vault.vaultAddress}\``);
  lines.push('');
  lines.push(
    `- **Network Anchor:** Solana Mainnet Epoch \`${vault.epoch}\` (${vault.epochProgressPct}% complete) · Slot \`${vault.slot.toLocaleString()}\` [E1]`
  );
  lines.push(`- **Policy Preset:** \`${policy.label}\` (Monthly Burn \`$${policy.monthlyBurnUsd.toLocaleString()}\`, Min Runway \`${policy.minRunwayMonths}m\`, Stablecoin Floor \`${policy.minStablecoinPct}%\`, Single-Token Cap \`${policy.maxSingleTokenPct}%\`)`);
  if (solShockPct !== 0) {
    lines.push(`- **Stress Scenario Applied:** \`${solShockPct}%\` shock on SOL & SOL-correlated holdings`);
  }
  lines.push(`- **Treasury Verdict:** **\`${evaluation.status}\`** [E2][E3]`);
  lines.push('');
  lines.push('## 1. Grounded Portfolio & Runway Summary');
  lines.push(`- **Total Vault NAV:** \`$${evaluation.totalNavUsd.toLocaleString()}\` across \`${evaluation.positions.length}\` priced positions (${vault.rawTokenAccountCount} SPL token accounts aggregated) [E2][E3]`);
  lines.push(`- **Stablecoin Liquidity:** \`$${evaluation.stablecoinUsd.toLocaleString()}\` (**\`${evaluation.stablecoinPct}%\`** of NAV → **\`${evaluation.runwayMonths}\` months** runway) [E2][E3]`);
  lines.push('');
  lines.push('| Asset | Amount | Price (USD) | Value (USD) | Weight | Deepest DEX Pool | Pool TVL |');
  lines.push('| :--- | ---: | ---: | ---: | ---: | :--- | ---: |');

  for (const pos of evaluation.positions.slice(0, 12)) {
    const pool = poolsByMint[pos.mint];
    const poolLabel = pool ? `${pool.pairName} (${pool.dex})` : '— (compliant/no swap)';
    const poolTvl = pool && pool.reserveUsd > 0 ? `$${Math.round(pool.reserveUsd).toLocaleString()}` : '—';
    lines.push(
      `| ${pos.symbol} | ${pos.amount.toLocaleString()} | $${pos.effectivePriceUsd.toLocaleString()} | $${pos.valueUsd.toLocaleString()} | ${pos.weightPct}% | ${poolLabel} | ${poolTvl} |`
    );
  }

  lines.push('');
  lines.push('## 2. Policy Guardrail Findings');
  if (evaluation.breaches.length === 0) {
    lines.push('- All runway, stablecoin floor, and concentration thresholds **PASS** under current live data [E2][E3].');
  } else {
    for (const b of evaluation.breaches) {
      lines.push(`- **[${b.severity}] \`${b.code}\`:** ${b.message} [E2][E3]`);
    }
  }

  lines.push('');
  lines.push('## 3. Recommended Squads v4 TWAP Rebalance Plan');
  if (rebalance.tranches.length === 0) {
    lines.push('- No swap proposal needed; vault remains compliant.');
  } else {
    const poolCitationId = citations.find((c) => c.scope === 'pool_liquidity')?.id || 'E3';
    lines.push(
      `- Total USDC conversion proposed: **\`$${rebalance.totalRebalanceUsd.toLocaleString()}\`** split across **\`${rebalance.tranches.length}\` tranche(s)** bounded to \`<= ${policy.maxPoolImpactPct}%\` of deepest pool reserve [${poolCitationId}].`
    );
    for (const tr of rebalance.tranches) {
      const impactText =
        tr.estimatedPriceImpactPct !== null ? `~${tr.estimatedPriceImpactPct}% est. pool impact` : 'manual quote required';
      lines.push(
        `  - **${tr.trancheId}** (T+${tr.twapWindowMinutes}m): Swap \`${tr.sellTokenAmount} ${tr.sellSymbol}\` (**\`$${tr.amountUsd.toLocaleString()}\`**) → \`USDC\` via \`${tr.routedPool.pairName}\` (${tr.routedPool.dex}, ${impactText}) [${poolCitationId}]`
      );
    }
  }

  lines.push('');
  lines.push('## 4. Machine-Verifiable Evidence Citations');
  for (const cite of citations) {
    lines.push(`- **[${cite.id}] ${cite.label}:** \`${cite.source}\``);
  }

  return lines.join('\n');
}

/**
 * Runs the end-to-end grounded 4-step treasury agent loop.
 * Accepts optional `mockData` for deterministic unit testing without hitting external RPCs.
 */
export async function runTreasuryAgent({
  vaultAddress,
  policy: policyInput = 'startup_runway_12m',
  solShockPct = 0,
  apiKey = '',
  mockData = null
} = {}) {
  const policy = normalizePolicy(policyInput);
  const toolTrace = [];
  const citations = [];

  // Step 1: Live Solana Mainnet Vault Inspection
  const vaultStep = await timedStep('inspect_solana_treasury', async () => {
    if (mockData?.vault) return mockData.vault;
    return fetchVaultHoldings(vaultAddress);
  });
  const vault = vaultStep.result;
  toolTrace.push({
    step: 1,
    tool: vaultStep.tool,
    status: 'OK',
    latencyMs: vaultStep.latencyMs,
    endpoint: vault.rpcEndpoint,
    summary: `Slot ${vault.slot} (Epoch ${vault.epoch}) · ${vault.holdings.length} tokens from ${vault.rawTokenAccountCount} accounts`
  });
  citations.push({
    id: 'E1',
    scope: 'solana_epoch',
    label: 'Solana Mainnet Epoch & Slot Anchor',
    source: `${vault.rpcEndpoint} getEpochInfo -> epoch ${vault.epoch}, slot ${vault.slot} (${vault.fetchedAt})`
  });
  citations.push({
    id: 'E2',
    scope: 'vault_holdings',
    label: 'Solana Onchain Balances (getBalance + getTokenAccountsByOwner)',
    source: `${vault.rpcEndpoint} owner=${vault.vaultAddress} -> ${vault.holdings.length} distinct mints`
  });

  // Step 2: Single Batched Live Price Lookup (CoinGecko -> GeckoTerminal fallback)
  const mints = vault.holdings.map((h) => h.mint);
  const priceStep = await timedStep('fetch_batched_token_prices', async () => {
    if (mockData?.priceData) return mockData.priceData;
    return fetchBatchedPrices(mints, { apiKey });
  });
  const priceData = priceStep.result;
  toolTrace.push({
    step: 2,
    tool: priceStep.tool,
    status: 'OK',
    latencyMs: priceStep.latencyMs,
    endpoint: priceData.source,
    summary: `Priced ${Object.keys(priceData.prices || {}).length}/${mints.length} SPL mints in 1 batched request`
  });
  citations.push({
    id: 'E3',
    scope: 'market_prices',
    label: 'Live Token Pricing Feed',
    source: `${priceData.endpoint} (${priceData.fetchedAt})`
  });

  // Step 3: Deterministic Treasury Policy Evaluation
  const policyStep = await timedStep('check_treasury_policy', async () =>
    evaluateTreasuryPolicy({
      holdings: vault.holdings,
      prices: priceData.prices,
      policy,
      solShockPct
    })
  );
  const evaluation = policyStep.result;
  toolTrace.push({
    step: 3,
    tool: policyStep.tool,
    status: evaluation.status,
    latencyMs: policyStep.latencyMs,
    endpoint: 'deterministic-policy-engine',
    summary: `NAV $${evaluation.totalNavUsd.toLocaleString()} · Runway ${evaluation.runwayMonths}m · ${evaluation.breaches.length} breach(es)`
  });

  // Step 4: Sequential Pool Depth Sizing + Squads v4 Proposal Drafting
  const targetMints = evaluation.targetRebalanceSells.map((t) => t.mint);
  const rebalanceStep = await timedStep('size_rebalance_and_draft_squads', async () => {
    const poolsByMint = mockData?.poolsByMint
      ? mockData.poolsByMint
      : targetMints.length > 0
      ? await fetchPoolsSequentially(targetMints, { apiKey })
      : {};
    const rebalance = sizeRebalanceTranches({ evaluation, poolsByMint, policy });
    return { poolsByMint, rebalance };
  });
  const { poolsByMint, rebalance } = rebalanceStep.result;
  toolTrace.push({
    step: 4,
    tool: rebalanceStep.tool,
    status: rebalance.tranches.length > 0 ? 'PROPOSAL_DRAFTED' : 'NO_ACTION_NEEDED',
    latencyMs: rebalanceStep.latencyMs,
    endpoint: targetMints.length > 0 ? 'api.geckoterminal.com/api/v2/networks/solana/tokens/{mint}/pools' : 'none',
    summary: `${rebalance.tranches.length} TWAP tranche(s) totaling $${rebalance.totalRebalanceUsd.toLocaleString()} -> USDC`
  });

  targetMints.forEach((mint, idx) => {
    const pool = poolsByMint[mint];
    if (pool) {
      citations.push({
        id: `E${4 + idx}`,
        scope: 'pool_liquidity',
        label: `Deepest DEX Pool for ${evaluation.targetRebalanceSells[idx]?.symbol || mint}`,
        source: `${pool.sourceUrl} -> ${pool.pairName} (${pool.dex}, TVL $${Math.round(pool.reserveUsd).toLocaleString()})`
      });
    }
  });

  const squadsProposal = {
    schema: 'squads-v4-rebalance-proposal/1.0',
    generatedBy: 'SquadSentinel AI',
    vaultAddress: vault.vaultAddress,
    anchoredEpoch: vault.epoch,
    anchoredSlot: vault.slot,
    createdAt: new Date().toISOString(),
    status: evaluation.status,
    policyPreset: policy.id,
    solShockPct: evaluation.solShockPct,
    metricsSnapshot: {
      totalNavUsd: evaluation.totalNavUsd,
      stablecoinUsd: evaluation.stablecoinUsd,
      stablecoinPct: evaluation.stablecoinPct,
      runwayMonths: evaluation.runwayMonths
    },
    breaches: evaluation.breaches,
    instructions: rebalance.tranches,
    evidenceIds: citations.map((c) => c.id),
    evidenceLedger: citations
  };

  const governanceMemoMarkdown = buildGovernanceMemo({
    vault,
    evaluation,
    rebalance,
    poolsByMint,
    citations
  });

  return {
    vault,
    priceData,
    evaluation,
    poolsByMint,
    rebalance,
    toolTrace,
    citations,
    squadsProposal,
    governanceMemoMarkdown
  };
}
