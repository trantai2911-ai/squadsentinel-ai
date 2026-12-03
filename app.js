import { PRESET_VAULTS } from './src/tokens.mjs';
import { DEFAULT_POLICIES } from './src/policy.mjs';
import { runTreasuryAgent } from './src/agent.mjs';

const els = {
  presetSelect: document.getElementById('presetSelect'),
  vaultInput: document.getElementById('vaultInput'),
  policySelect: document.getElementById('policySelect'),
  burnInput: document.getElementById('burnInput'),
  runwayInput: document.getElementById('runwayInput'),
  stableFloorInput: document.getElementById('stableFloorInput'),
  tokenCapInput: document.getElementById('tokenCapInput'),
  impactInput: document.getElementById('impactInput'),
  shockRange: document.getElementById('shockRange'),
  shockLabel: document.getElementById('shockLabel'),
  cgKeyInput: document.getElementById('cgKeyInput'),
  presetNote: document.getElementById('presetNote'),
  runBtn: document.getElementById('runBtn'),
  errorBanner: document.getElementById('errorBanner'),
  anchorChip: document.getElementById('anchorChip'),
  kpiNav: document.getElementById('kpiNav'),
  kpiAccounts: document.getElementById('kpiAccounts'),
  kpiRunway: document.getElementById('kpiRunway'),
  kpiStablePct: document.getElementById('kpiStablePct'),
  kpiStatus: document.getElementById('kpiStatus'),
  kpiBreachCount: document.getElementById('kpiBreachCount'),
  kpiRebalance: document.getElementById('kpiRebalance'),
  kpiTranches: document.getElementById('kpiTranches'),
  traceList: document.getElementById('traceList'),
  breachList: document.getElementById('breachList'),
  holdingsBody: document.getElementById('holdingsBody'),
  outputPre: document.getElementById('outputPre'),
  citationsPanel: document.getElementById('citationsPanel'),
  copyOutputBtn: document.getElementById('copyOutputBtn'),
  downloadJsonBtn: document.getElementById('downloadJsonBtn')
};

let latestResult = null;
let activeTab = 'squads';

function fmtUsd(val) {
  return `$${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function applyPolicyPreset(presetId) {
  const p = DEFAULT_POLICIES[presetId] || DEFAULT_POLICIES.startup_runway_12m;
  els.burnInput.value = p.monthlyBurnUsd;
  els.runwayInput.value = p.minRunwayMonths;
  els.stableFloorInput.value = p.minStablecoinPct;
  els.tokenCapInput.value = p.maxSingleTokenPct;
  els.impactInput.value = p.maxPoolImpactPct;
}

function initSelectors() {
  for (const preset of PRESET_VAULTS) {
    const opt = document.createElement('option');
    opt.value = preset.address;
    opt.textContent = preset.label;
    els.presetSelect.appendChild(opt);
  }
  els.vaultInput.value = PRESET_VAULTS[0].address;
  els.presetNote.textContent = PRESET_VAULTS[0].note;

  for (const [id, pol] of Object.entries(DEFAULT_POLICIES)) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = pol.label;
    els.policySelect.appendChild(opt);
  }
  applyPolicyPreset('startup_runway_12m');
}

function renderActiveTab() {
  if (!latestResult) return;
  if (activeTab === 'citations') {
    els.outputPre.classList.add('hidden');
    els.citationsPanel.classList.remove('hidden');
    els.citationsPanel.innerHTML = latestResult.citations
      .map(
        (c) => `<div class="cite-card">
          <div><span class="cite-id">[${c.id}]</span><strong>${c.label}</strong></div>
          <span class="cite-src">${c.source}</span>
        </div>`
      )
      .join('');
    return;
  }

  els.citationsPanel.classList.add('hidden');
  els.outputPre.classList.remove('hidden');
  els.outputPre.textContent =
    activeTab === 'squads'
      ? JSON.stringify(latestResult.squadsProposal, null, 2)
      : latestResult.governanceMemoMarkdown;
}

function renderResult(data) {
  latestResult = data;
  const { vault, evaluation, rebalance, poolsByMint, toolTrace } = data;

  els.anchorChip.textContent = `Epoch ${vault.epoch} (${vault.epochProgressPct}%) · Slot ${vault.slot.toLocaleString()}`;
  els.kpiNav.textContent = fmtUsd(evaluation.totalNavUsd);
  els.kpiAccounts.textContent = `${evaluation.positions.length} priced tokens (${vault.rawTokenAccountCount} SPL accts)`;
  els.kpiRunway.textContent = `${evaluation.runwayMonths} mo`;
  els.kpiStablePct.textContent = `${evaluation.stablecoinPct}% stablecoin (${fmtUsd(evaluation.stablecoinUsd)})`;

  els.kpiStatus.textContent = evaluation.status;
  els.kpiStatus.className = `kpi-value ${evaluation.status === 'COMPLIANT' ? 'status-pass' : 'status-warn'}`;
  els.kpiBreachCount.textContent = `${evaluation.breaches.length} policy breach(es)`;

  els.kpiRebalance.textContent = fmtUsd(rebalance.totalRebalanceUsd);
  els.kpiTranches.textContent = `${rebalance.tranches.length} TWAP tranche(s) -> USDC`;

  els.traceList.innerHTML = toolTrace
    .map(
      (t) => `<div class="trace-item">
        <div class="trace-top">
          <span>Step ${t.step}: <span class="trace-code">${t.tool}</span></span>
          <span>${t.status} · ${t.latencyMs}ms</span>
        </div>
        <div class="muted">${t.summary}</div>
      </div>`
    )
    .join('');

  els.breachList.innerHTML =
    evaluation.breaches.length === 0
      ? `<div class="breach-item sev-PASS"><strong>COMPLIANT:</strong> All runway, stablecoin floor, and concentration rules pass.</div>`
      : evaluation.breaches
          .map(
            (b) => `<div class="breach-item sev-${b.severity}">
              <div><strong>[${b.severity}] ${b.code}</strong> · ${b.metric}</div>
              <div class="muted">${b.message}</div>
            </div>`
          )
          .join('');

  els.holdingsBody.innerHTML = evaluation.positions
    .map((pos) => {
      const pool = poolsByMint[pos.mint];
      const chgClass = pos.change24hPct >= 0 ? 'pos' : 'neg';
      return `<tr>
        <td><strong>${pos.symbol}</strong>${pos.isStablecoin ? ' <span class="muted">(Stable)</span>' : ''}</td>
        <td class="num">${pos.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td>
        <td class="num">$${pos.effectivePriceUsd.toLocaleString()}</td>
        <td class="num ${chgClass}">${pos.change24hPct >= 0 ? '+' : ''}${pos.change24hPct}%</td>
        <td class="num">${fmtUsd(pos.valueUsd)}</td>
        <td class="num">${pos.weightPct}%</td>
        <td>${pool ? `${pool.pairName} <span class="muted">(${pool.dex})</span>` : '<span class="muted">Compliant / no swap</span>'}</td>
        <td class="num">${pool && pool.reserveUsd > 0 ? fmtUsd(Math.round(pool.reserveUsd)) : '—'}</td>
      </tr>`;
    })
    .join('');

  renderActiveTab();
}

async function runAudit() {
  els.errorBanner.classList.add('hidden');
  els.runBtn.disabled = true;
  els.runBtn.textContent = 'Running Grounded Agent Loop…';

  try {
    const data = await runTreasuryAgent({
      vaultAddress: els.vaultInput.value.trim(),
      policy: {
        id: els.policySelect.value,
        monthlyBurnUsd: Number(els.burnInput.value),
        minRunwayMonths: Number(els.runwayInput.value),
        minStablecoinPct: Number(els.stableFloorInput.value),
        maxSingleTokenPct: Number(els.tokenCapInput.value),
        maxPoolImpactPct: Number(els.impactInput.value)
      },
      solShockPct: Number(els.shockRange.value),
      apiKey: els.cgKeyInput.value.trim()
    });
    renderResult(data);
  } catch (err) {
    els.errorBanner.textContent = `Audit failed: ${err.message}`;
    els.errorBanner.classList.remove('hidden');
  } finally {
    els.runBtn.disabled = false;
    els.runBtn.textContent = 'Run Grounded Agent Audit';
  }
}

initSelectors();

els.presetSelect.addEventListener('change', () => {
  const chosen = PRESET_VAULTS.find((p) => p.address === els.presetSelect.value);
  els.vaultInput.value = els.presetSelect.value;
  if (chosen) els.presetNote.textContent = chosen.note;
  void runAudit();
});

els.policySelect.addEventListener('change', () => {
  applyPolicyPreset(els.policySelect.value);
});

els.shockRange.addEventListener('input', () => {
  const val = Number(els.shockRange.value);
  els.shockLabel.textContent = `${val > 0 ? '+' : ''}${val}%`;
});

els.runBtn.addEventListener('click', () => {
  void runAudit();
});

for (const btn of document.querySelectorAll('.tab-btn')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.tab-btn')) b.classList.remove('active');
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    renderActiveTab();
  });
}

els.copyOutputBtn.addEventListener('click', async () => {
  if (!latestResult) return;
  const text =
    activeTab === 'squads'
      ? JSON.stringify(latestResult.squadsProposal, null, 2)
      : activeTab === 'memo'
      ? latestResult.governanceMemoMarkdown
      : JSON.stringify(latestResult.citations, null, 2);
  await navigator.clipboard.writeText(text);
  els.copyOutputBtn.textContent = 'Copied!';
  setTimeout(() => {
    els.copyOutputBtn.textContent = 'Copy Active View';
  }, 1400);
});

els.downloadJsonBtn.addEventListener('click', () => {
  if (!latestResult) return;
  const blob = new Blob([JSON.stringify(latestResult.squadsProposal, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `squads-rebalance-${latestResult.vault.vaultAddress.slice(0, 6)}.json`;
  a.click();
});

void runAudit();
