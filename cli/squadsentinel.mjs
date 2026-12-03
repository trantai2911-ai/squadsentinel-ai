#!/usr/bin/env node
/**
 * SquadSentinel AI CLI — Run a grounded Solana treasury audit or verify the stdio MCP server.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESET_VAULTS } from '../src/tokens.mjs';
import { runTreasuryAgent } from '../src/agent.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    vault: PRESET_VAULTS[0].address,
    preset: 'startup_runway_12m',
    burn: undefined,
    shock: 0,
    format: 'memo',
    mcpSmoke: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--vault' && argv[i + 1]) opts.vault = argv[++i];
    else if (arg === '--preset' && argv[i + 1]) opts.preset = argv[++i];
    else if (arg === '--burn' && argv[i + 1]) opts.burn = Number(argv[++i]);
    else if (arg === '--shock' && argv[i + 1]) opts.shock = Number(argv[++i]);
    else if (arg === '--format' && argv[i + 1]) opts.format = argv[++i];
    else if (arg === '--mcp-smoke') opts.mcpSmoke = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: squadsentinel [--vault <pubkey>] [--preset startup_runway_12m|conservative_dao|growth_vault] [--burn <usd>] [--shock <pct>] [--format memo|squads|json] [--mcp-smoke]'
      );
      process.exit(0);
    }
  }
  return opts;
}

export async function runMcpSmoke() {
  const serverPath = path.join(ROOT, 'mcp', 'server.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const responses = [];
    let outBuf = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('MCP smoke test timed out'));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      outBuf += chunk.toString('utf8');
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        responses.push(JSON.parse(line));
        if (responses.length >= 3) {
          clearTimeout(timer);
          child.kill();
          resolve(responses);
        }
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    const sampleHoldings = [
      { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', amount: 1000, isStablecoin: false, isSolCorrelated: true },
      { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', amount: 25000, isStablecoin: true, isSolCorrelated: false }
    ];
    const samplePrices = {
      So11111111111111111111111111111111111111112: { usd: 80, change24hPct: -3.2 },
      EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { usd: 1, change24hPct: 0 }
    };

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '1.0' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'check_treasury_policy', arguments: { holdings: sampleHoldings, prices: samplePrices, policyPreset: 'startup_runway_12m' } } }
    ];

    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mcpSmoke) {
    const resps = await runMcpSmoke();
    const listToolNames = resps[1]?.result?.tools?.map((t) => t.name) || [];
    const policyParsed = JSON.parse(resps[2]?.result?.content?.[0]?.text || '{}');
    console.log(
      JSON.stringify(
        {
          mcpServer: resps[0]?.result?.serverInfo,
          toolsCount: listToolNames.length,
          tools: listToolNames,
          samplePolicyStatus: policyParsed.status,
          sampleBreaches: policyParsed.breaches?.map((b) => b.code)
        },
        null,
        2
      )
    );
    return;
  }

  const result = await runTreasuryAgent({
    vaultAddress: opts.vault,
    policy: { id: opts.preset, monthlyBurnUsd: opts.burn },
    solShockPct: opts.shock,
    apiKey: process.env.COINGECKO_API_KEY || ''
  });

  if (opts.format === 'squads') {
    console.log(JSON.stringify(result.squadsProposal, null, 2));
  } else if (opts.format === 'json') {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.governanceMemoMarkdown);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(`SquadSentinel error: ${err.message}`);
    process.exit(1);
  });
}
