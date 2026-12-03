/**
 * Deterministic Solana treasury policy evaluator and TWAP pool-depth rebalance sizer.
 * Safe in both Node.js and static browser bundles with zero ungrounded estimates.
 */

import { USDC_MINT } from './tokens.mjs';

export const DEFAULT_POLICIES = {
  startup_runway_12m: {
    id: 'startup_runway_12m',
    label: 'Startup 12m Runway Policy',
    monthlyBurnUsd: 65000,
    minRunwayMonths: 12,
    minStablecoinPct: 35,
    maxSingleTokenPct: 40,
    maxPoolImpactPct: 1.0,
    slippageBps: 50
  },
  conservative_dao: {
    id: 'conservative_dao',
    label: 'Conservative DAO Treasury',
    monthlyBurnUsd: 100000,
    minRunwayMonths: 18,
    minStablecoinPct: 50,
    maxSingleTokenPct: 30,
    maxPoolImpactPct: 0.75,
    slippageBps: 30
  },
  growth_vault: {
    id: 'growth_vault',
    label: 'Growth Ecosystem Vault',
    monthlyBurnUsd: 40000,
    minRunwayMonths: 9,
    minStablecoinPct: 25,
    maxSingleTokenPct: 55,
    maxPoolImpactPct: 1.5,
    slippageBps: 75
  }
};

export function normalizePolicy(policyOrPreset = {}) {
  const preset =
    typeof policyOrPreset === 'string'
      ? DEFAULT_POLICIES[policyOrPreset] || DEFAULT_POLICIES.startup_runway_12m
      : DEFAULT_POLICIES[policyOrPreset?.id] || DEFAULT_POLICIES.startup_runway_12m;

  const custom = typeof policyOrPreset === 'object' && policyOrPreset !== null ? policyOrPreset : {};
  return {
    id: custom.id || preset.id,
    label: custom.label || preset.label,
    monthlyBurnUsd: Math.max(1000, Number(custom.monthlyBurnUsd ?? preset.monthlyBurnUsd)),
    minRunwayMonths: Math.max(1, Number(custom.minRunwayMonths ?? preset.minRunwayMonths)),
    minStablecoinPct: Math.min(95, Math.max(5, Number(custom.minStablecoinPct ?? preset.minStablecoinPct))),
    maxSingleTokenPct: Math.min(95, Math.max(10, Number(custom.maxSingleTokenPct ?? preset.maxSingleTokenPct))),
    maxPoolImpactPct: Math.min(5, Math.max(0.1, Number(custom.maxPoolImpactPct ?? preset.maxPoolImpactPct))),
    slippageBps: Math.min(500, Math.max(5, Number(custom.slippageBps ?? preset.slippageBps)))
  };
}

/**
 * Evaluates vault holdings against live token prices and treasury policy guardrails.
 */
export function evaluateTreasuryPolicy({ holdings = [], prices = {}, policy: policyInput, solShockPct = 0 }) {
  const policy = normalizePolicy(policyInput);
  const shockFactor = Math.max(0.1, 1 + Number(solShockPct || 0) / 100);

  const valuedHoldings = holdings
    .map((h) => {
      const p = prices[h.mint] || { usd: h.isStablecoin ? 1 : 0, change24hPct: 0 };
      const baseUsd = Number(p.usd || 0);
      const stressedPriceUsd = h.isStablecoin || !h.isSolCorrelated ? baseUsd : baseUsd * shockFactor;
      const valueUsd = h.amount * stressedPriceUsd;
      return {
        ...h,
        spotPriceUsd: Number(baseUsd.toFixed(6)),
        effectivePriceUsd: Number(stressedPriceUsd.toFixed(6)),
        change24hPct: Number(Number(p.change24hPct || 0).toFixed(2)),
        valueUsd: Number(valueUsd.toFixed(2)),
        priced: baseUsd > 0
      };
    })
    .filter((h) => h.valueUsd > 0.01)
    .sort((a, b) => b.valueUsd - a.valueUsd);

  const totalNavUsd = Number(valuedHoldings.reduce((s, h) => s + h.valueUsd, 0).toFixed(2));
  const stablecoinUsd = Number(
    valuedHoldings.filter((h) => h.isStablecoin).reduce((s, h) => s + h.valueUsd, 0).toFixed(2)
  );
  const volatileUsd = Number((totalNavUsd - stablecoinUsd).toFixed(2));
  const stablecoinPct = totalNavUsd > 0 ? Number(((stablecoinUsd / totalNavUsd) * 100).toFixed(2)) : 0;
  const runwayMonths = Number((stablecoinUsd / policy.monthlyBurnUsd).toFixed(2));

  const positions = valuedHoldings.map((h) => ({
    ...h,
    weightPct: totalNavUsd > 0 ? Number(((h.valueUsd / totalNavUsd) * 100).toFixed(2)) : 0
  }));

  const breaches = [];

  // 1. Minimum stablecoin runway months
  const requiredRunwayUsd = policy.monthlyBurnUsd * policy.minRunwayMonths;
  const runwayShortfallUsd = Math.max(0, Number((requiredRunwayUsd - stablecoinUsd).toFixed(2)));
  if (runwayMonths < policy.minRunwayMonths && volatileUsd > 0) {
    breaches.push({
      code: 'RUNWAY_BELOW_MIN',
      severity: runwayMonths < policy.minRunwayMonths * 0.6 ? 'CRITICAL' : 'HIGH',
      metric: `${runwayMonths}m vs >= ${policy.minRunwayMonths}m`,
      shortfallUsd: Math.min(runwayShortfallUsd, volatileUsd),
      message: `Stablecoin runway is ${runwayMonths} months ($${stablecoinUsd.toLocaleString()}), below the ${policy.minRunwayMonths}-month floor ($${requiredRunwayUsd.toLocaleString()}).`
    });
  }

  // 2. Minimum stablecoin allocation floor
  const minStableUsdByPct = (policy.minStablecoinPct / 100) * totalNavUsd;
  const stablePctShortfallUsd = Math.max(0, Number((minStableUsdByPct - stablecoinUsd).toFixed(2)));
  if (stablecoinPct < policy.minStablecoinPct && totalNavUsd > 0) {
    breaches.push({
      code: 'STABLECOIN_FLOOR_BREACH',
      severity: 'HIGH',
      metric: `${stablecoinPct}% vs >= ${policy.minStablecoinPct}%`,
      shortfallUsd: stablePctShortfallUsd,
      message: `Stablecoin allocation is ${stablecoinPct}%, below the ${policy.minStablecoinPct}% treasury floor (shortfall $${stablePctShortfallUsd.toLocaleString()}).`
    });
  }

  // 3. Per-token concentration cap (non-stablecoins)
  const capUsd = (policy.maxSingleTokenPct / 100) * totalNavUsd;
  const overweightPositions = [];
  for (const pos of positions) {
    if (!pos.isStablecoin && pos.weightPct > policy.maxSingleTokenPct) {
      const excessUsd = Number((pos.valueUsd - capUsd).toFixed(2));
      overweightPositions.push({ ...pos, excessUsd });
      breaches.push({
        code: 'SINGLE_TOKEN_OVERWEIGHT',
        severity: pos.weightPct > policy.maxSingleTokenPct * 1.4 ? 'CRITICAL' : 'MEDIUM',
        mint: pos.mint,
        symbol: pos.symbol,
        metric: `${pos.weightPct}% vs <= ${policy.maxSingleTokenPct}%`,
        excessUsd,
        message: `${pos.symbol} represents ${pos.weightPct}% ($${pos.valueUsd.toLocaleString()}), exceeding the ${policy.maxSingleTokenPct}% cap by $${excessUsd.toLocaleString()}.`
      });
    }
  }

  const sellTargets = new Map();
  for (const pos of overweightPositions) {
    sellTargets.set(pos.mint, (sellTargets.get(pos.mint) || 0) + pos.excessUsd);
  }

  // Remaining USDC needed to cover runway / floor deficits beyond single-token trims
  const totalStableTargetUsd = Math.min(totalNavUsd, Math.max(requiredRunwayUsd, minStableUsdByPct));
  const netStableDeficitUsd = Math.max(0, Number((totalStableTargetUsd - stablecoinUsd).toFixed(2)));
  let coveredByOverweight = 0;
  for (const amt of sellTargets.values()) coveredByOverweight += amt;

  let remainingNeeded = Math.max(0, Number((netStableDeficitUsd - coveredByOverweight).toFixed(2)));
  if (remainingNeeded > 0) {
    const nonStables = positions.filter((p) => !p.isStablecoin);
    for (const pos of nonStables) {
      if (remainingNeeded <= 0) break;
      const alreadyPlanned = sellTargets.get(pos.mint) || 0;
      const available = Math.max(0, pos.valueUsd - alreadyPlanned);
      if (available <= 0) continue;
      const addSell = Math.min(available, remainingNeeded);
      sellTargets.set(pos.mint, Number((alreadyPlanned + addSell).toFixed(2)));
      remainingNeeded = Number((remainingNeeded - addSell).toFixed(2));
    }
  }

  const targetRebalanceSells = [...sellTargets.entries()]
    .filter(([, usd]) => usd >= 1)
    .map(([mint, sellUsd]) => {
      const pos = positions.find((p) => p.mint === mint);
      return {
        mint,
        symbol: pos?.symbol || mint.slice(0, 6),
        sellUsd: Number(sellUsd.toFixed(2)),
        sellTokenAmount: pos && pos.effectivePriceUsd > 0 ? Number((sellUsd / pos.effectivePriceUsd).toFixed(6)) : 0,
        effectivePriceUsd: pos?.effectivePriceUsd || 0
      };
    });

  return {
    policy,
    solShockPct: Number(solShockPct || 0),
    totalNavUsd,
    stablecoinUsd,
    volatileUsd,
    stablecoinPct,
    runwayMonths,
    status: breaches.length === 0 ? 'COMPLIANT' : 'REBALANCE_REQUIRED',
    breaches,
    positions,
    targetRebalanceSells
  };
}

/**
 * Splits required sell amounts into TWAP swap tranches capped by maxPoolImpactPct
 * of each token's deepest verified Solana DEX liquidity pool.
 */
export function sizeRebalanceTranches({ evaluation, poolsByMint = {}, policy: policyInput }) {
  const policy = normalizePolicy(policyInput || evaluation?.policy);
  const tranches = [];
  const executionNotes = [];

  for (const target of evaluation.targetRebalanceSells || []) {
    const pool = poolsByMint[target.mint] || { reserveUsd: 0, pairName: 'Unindexed pool', dex: 'unknown', poolAddress: 'n/a' };
    const reserveUsd = Number(pool.reserveUsd || 0);
    // Depth limit: maxPoolImpactPct% of total pool TVL caps price impact <= maxPoolImpactPct%
    const maxSafeTrancheUsd =
      reserveUsd > 0 ? Math.max(25, Number(((reserveUsd * policy.maxPoolImpactPct) / 100).toFixed(2))) : target.sellUsd;

    if (reserveUsd <= 0) {
      executionNotes.push(
        `${target.symbol}: No indexed pool depth found; manual OTC or Jupiter split review required before executing $${target.sellUsd.toLocaleString()}.`
      );
    }

    const numTranches = Math.max(1, Math.ceil(target.sellUsd / maxSafeTrancheUsd));
    const perTrancheUsd = Number((target.sellUsd / numTranches).toFixed(2));

    for (let idx = 0; idx < numTranches; idx += 1) {
      const amountUsd =
        idx === numTranches - 1
          ? Number((target.sellUsd - perTrancheUsd * (numTranches - 1)).toFixed(2))
          : perTrancheUsd;
      const tokenAmount =
        target.effectivePriceUsd > 0 ? Number((amountUsd / target.effectivePriceUsd).toFixed(6)) : 0;
      // Constant-product x*y=k half-reserve impact approximation for swap side
      const estimatedPriceImpactPct =
        reserveUsd > 0 ? Number(((amountUsd / Math.max(1, reserveUsd)) * 100).toFixed(4)) : null;

      tranches.push({
        trancheId: `${target.symbol}-USDC-${idx + 1}`,
        action: 'SWAP_TO_USDC',
        sellMint: target.mint,
        sellSymbol: target.symbol,
        buyMint: USDC_MINT,
        buySymbol: 'USDC',
        amountUsd,
        sellTokenAmount: tokenAmount,
        estimatedPriceImpactPct,
        twapWindowMinutes: idx * 20,
        slippageBps: policy.slippageBps,
        routedPool: {
          dex: pool.dex,
          pairName: pool.pairName,
          poolAddress: pool.poolAddress,
          reserveUsd
        }
      });
    }
  }

  return {
    tranches,
    totalRebalanceUsd: Number(tranches.reduce((s, t) => s + t.amountUsd, 0).toFixed(2)),
    executionNotes
  };
}
