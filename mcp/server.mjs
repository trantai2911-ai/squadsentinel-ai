#!/usr/bin/env node
/**
 * SquadSentinel AI — Zero-dependency MCP (Model Context Protocol) stdio Server.
 * Implements JSON-RPC 2.0 over stdio supporting both newline-delimited JSON
 * and Content-Length LSP/MCP framing, exposing 4 grounded Solana treasury tools.
 */

import { fetchVaultHoldings } from '../src/solana.mjs';
import { fetchBatchedPrices, fetchPoolsSequentially } from '../src/coingecko.mjs';
import { evaluateTreasuryPolicy, normalizePolicy, sizeRebalanceTranches } from '../src/policy.mjs';
import { runTreasuryAgent } from '../src/agent.mjs';

const SERVER_INFO = { name: 'squadsentinel-mcp', version: '1.0.0' };
const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'inspect_solana_treasury',
    description:
      'Fetch live Solana Mainnet SOL + aggregated SPL token balances and anchor epoch/slot metadata for a Squads or DAO vault address.',
    inputSchema: {
      type: 'object',
      properties: {
        vaultAddress: { type: 'string', description: 'Solana base58 public key / Squads vault address' }
      },
      required: ['vaultAddress']
    }
  },
  {
    name: 'check_treasury_policy',
    description:
      'Evaluate treasury holdings against runway, stablecoin floor, and single-token concentration guardrails with optional SOL shock stress test.',
    inputSchema: {
      type: 'object',
      properties: {
        holdings: { type: 'array', description: 'Array of { mint, symbol, amount, isStablecoin, isSolCorrelated }' },
        prices: { type: 'object', description: 'Optional map of { [mint]: { usd, change24hPct } }; fetched live if omitted' },
        policyPreset: { type: 'string', enum: ['startup_runway_12m', 'conservative_dao', 'growth_vault'] },
        monthlyBurnUsd: { type: 'number' },
        minRunwayMonths: { type: 'number' },
        minStablecoinPct: { type: 'number' },
        maxSingleTokenPct: { type: 'number' },
        solShockPct: { type: 'number' }
      },
      required: ['holdings']
    }
  },
  {
    name: 'size_rebalance_tranches',
    description:
      'Query deepest Solana DEX pool reserves via GeckoTerminal/CoinGecko and split rebalance swaps into TWAP tranches bounded by maxPoolImpactPct.',
    inputSchema: {
      type: 'object',
      properties: {
        evaluation: { type: 'object', description: 'Result returned from check_treasury_policy' },
        maxPoolImpactPct: { type: 'number', description: 'Maximum % of pool reserve per tranche (default 1.0)' }
      },
      required: ['evaluation']
    }
  },
  {
    name: 'draft_squads_proposal',
    description:
      'Run the full grounded 4-step treasury audit on a live Solana vault and produce a Squads v4 rebalance JSON payload + Markdown memo with [E1..En] evidence citations.',
    inputSchema: {
      type: 'object',
      properties: {
        vaultAddress: { type: 'string', description: 'Solana Mainnet vault address' },
        policyPreset: { type: 'string', enum: ['startup_runway_12m', 'conservative_dao', 'growth_vault'] },
        monthlyBurnUsd: { type: 'number' },
        solShockPct: { type: 'number' }
      },
      required: ['vaultAddress']
    }
  }
];

async function executeTool(name, args = {}) {
  switch (name) {
    case 'inspect_solana_treasury': {
      return await fetchVaultHoldings(args.vaultAddress);
    }
    case 'check_treasury_policy': {
      let prices = args.prices;
      if (!prices) {
        const mints = (args.holdings || []).map((h) => h.mint);
        const live = await fetchBatchedPrices(mints);
        prices = live.prices;
      }
      const policy = normalizePolicy({
        id: args.policyPreset || 'startup_runway_12m',
        monthlyBurnUsd: args.monthlyBurnUsd,
        minRunwayMonths: args.minRunwayMonths,
        minStablecoinPct: args.minStablecoinPct,
        maxSingleTokenPct: args.maxSingleTokenPct
      });
      return evaluateTreasuryPolicy({
        holdings: args.holdings || [],
        prices,
        policy,
        solShockPct: Number(args.solShockPct || 0)
      });
    }
    case 'size_rebalance_tranches': {
      const evaluation = args.evaluation || {};
      const targetMints = (evaluation.targetRebalanceSells || []).map((t) => t.mint);
      const poolsByMint = await fetchPoolsSequentially(targetMints);
      const policy = normalizePolicy({
        ...(evaluation.policy || {}),
        maxPoolImpactPct: args.maxPoolImpactPct ?? evaluation.policy?.maxPoolImpactPct
      });
      return sizeRebalanceTranches({ evaluation, poolsByMint, policy });
    }
    case 'draft_squads_proposal': {
      const result = await runTreasuryAgent({
        vaultAddress: args.vaultAddress,
        policy: {
          id: args.policyPreset || 'startup_runway_12m',
          monthlyBurnUsd: args.monthlyBurnUsd
        },
        solShockPct: Number(args.solShockPct || 0)
      });
      return {
        squadsProposal: result.squadsProposal,
        governanceMemoMarkdown: result.governanceMemoMarkdown
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

let useContentLengthFraming = false;

function writeMessage(msg) {
  const json = JSON.stringify(msg);
  if (useContentLengthFraming) {
    const bytes = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleJsonRpc(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    if (method === 'initialize') {
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }
    if (method === 'ping') {
      return writeMessage({ jsonrpc: '2.0', id, result: {} });
    }
    if (method === 'tools/list') {
      return writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    }
    if (method === 'tools/call') {
      const output = await executeTool(params?.name, params?.arguments || {});
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
          isError: false
        }
      });
    }
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` }
      });
    }
  } catch (err) {
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Tool execution error: ${err.message}` }],
          isError: true
        }
      });
    }
  }
}

let buffer = Buffer.alloc(0);

function pumpBuffer() {
  while (buffer.length > 0) {
    const headerStart = buffer.indexOf('Content-Length:');
    if (headerStart === 0) {
      useContentLengthFraming = true;
      const sep = buffer.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const headerText = buffer.slice(0, sep).toString('utf8');
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        buffer = buffer.slice(sep + 4);
        continue;
      }
      const len = Number(match[1]);
      if (buffer.length < sep + 4 + len) return;
      const body = buffer.slice(sep + 4, sep + 4 + len).toString('utf8');
      buffer = buffer.slice(sep + 4 + len);
      void handleJsonRpc(JSON.parse(body));
      continue;
    }

    const nl = buffer.indexOf('\n');
    if (nl === -1) return;
    const line = buffer.slice(0, nl).toString('utf8').trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    void handleJsonRpc(JSON.parse(line));
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  pumpBuffer();
});

process.stdin.resume();
