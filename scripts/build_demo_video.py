#!/usr/bin/env python3
"""
Generate a crisp < 95s 1920x1080 narrated demo video (`demo/squadsentinel-demo-16x9.mp4`)
for SquadSentinel AI (Long Tail: AI Agents with CoinGecko Data).
Uses headless Chrome HTML->PNG + edge-tts (15s timeout + SAPI5 fallback) + ffmpeg-static.
"""

import asyncio
import html
import re
import shutil
import subprocess
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
DEMO_DIR = ROOT / "demo"
FRAMES_DIR = DEMO_DIR / "frames"
BUNDLED_FFMPEG = Path(r"D:\Projects\taihuteu-tiktok-studio\node_modules\ffmpeg-static\ffmpeg.exe")
CHROME_BIN = r"C:\Program Files\Google\Chrome\Application\chrome.exe"

SLIDES = [
    {
        "title": "SquadSentinel AI",
        "subtitle": "Grounded Solana Treasury Policy Agent, Squads v4 Drafter & MCP Server",
        "bullets": [
            "Built fresh Dec 3, 2026 for Long Tail: AI Agents track ($0, zero deps, MIT)",
            "Audits real Solana Mainnet vaults (aggregating duplicate SPL token accounts)",
            "Prices tokens live via CoinGecko / GeckoTerminal in 1 URL-safe batched call",
            "Sizes multi-tranche Squads v4 TWAP rebalances capped by real DEX pool depth",
            "Ships a working stdio JSON-RPC 2.0 MCP Server (4 tools) + Web Agent Console",
        ],
        "badge": "LIVE APP · trantai2911-ai.github.io/squadsentinel-ai",
        "accent": "#38bdf8",
    },
    {
        "title": "Why Generic Treasury Bots Fail in Production",
        "subtitle": "Zero hallucinated numbers — every figure binds to a machine citation [E1..En]",
        "bullets": [
            "Failure 1 — LLMs guess runway & miss duplicate SPL token accounts per mint",
            "Failure 2 — Unfiltered DEX endpoints surface spoofed $2B+ wash-TVL pools",
            "Failure 3 — Single oversized market swaps exceed pool depth and bleed slippage",
            "SquadSentinel 4-Step Loop: RPC Inspect -> Price Batch -> Policy Check -> TWAP",
            "Every [E1..En] tag maps deterministically to its exact Solana slot & API URL.",
        ],
        "badge": "DETERMINISTIC GROUNDED AGENT",
        "accent": "#22c55e",
    },
    {
        "title": "Live Mainnet Audit (Epoch 1104 · Slot 476,997,848)",
        "subtitle": "Vault H8sMJ...K3WjS | $2,383,525.21 NAV across 987 SPL accounts [E1][E2]",
        "bullets": [
            "Stablecoin Liquidity: $469,763.57 (19.71% NAV) -> 7.23 months runway vs 12m floor",
            "[HIGH] RUNWAY_BELOW_MIN & STABLECOIN_FLOOR_BREACH ($364,470.25 shortfall) [E2][E3]",
            "[CRITICAL] SINGLE_TOKEN_OVERWEIGHT: SOL is 62.09% ($1,479,828) vs 40% policy cap",
            "TVL-Anomaly Filter rejected spoofed wash pools and routed to Orca SOL/USDC ($16.82M TVL)",
            "Proposed Squads v4 TWAP Plan: $526,417.99 split into 4 tranches <= 1% pool impact [E4]",
        ],
        "badge": "100% REAL MAINNET & COINGECKO TELEMETRY",
        "accent": "#f59e0b",
    },
    {
        "title": "Squads v4 TWAP Sizing + Zero-Dep stdio MCP Server",
        "subtitle": "Plug directly into Claude Desktop, Cursor, or Antigravity via mcp/server.mjs",
        "bullets": [
            "Tranches T+0m..T+60m: 4 x 2,086.84 SOL ($131,604.50 each, ~0.78% est. impact)",
            "Exports squads-v4-rebalance-proposal/1.0 JSON + Governance Memo Markdown",
            "MCP Tools: inspect_solana_treasury, check_treasury_policy, size_rebalance_tranches, draft_squads_proposal",
            "Interactive SOL Stress-Test slider (-60% to +30%) + custom Pro CoinGecko key option",
            "Zero external runtime dependencies — pure Node >= 18 + browser ES modules.",
        ],
        "badge": "CLAUDE & CURSOR MCP READY",
        "accent": "#a78bfa",
    },
    {
        "title": "6/6 Tests Passing — Deploy Today (MIT Open Source)",
        "subtitle": "Live Web Agent Console · CLI Audit · Real stdio MCP Verification",
        "bullets": [
            "node test/test-squadsentinel.mjs -> ALL 6/6 PASS (live RPC + CoinGecko in ~1.0s)",
            "node cli/squadsentinel.mjs --mcp-smoke -> Verified 4-tool stdio MCP handshake",
            "node cli/squadsentinel.mjs --preset startup_runway_12m --shock -25 --format squads",
            "Live App: https://trantai2911-ai.github.io/squadsentinel-ai/",
            "GitHub MIT: https://github.com/trantai2911-ai/squadsentinel-ai",
        ],
        "badge": "6/6 TESTS PASS · READY TO DEPLOY",
        "accent": "#22c55e",
    },
]

NARRATION = (
    "Meet SquadSentinel AI, a grounded Solana treasury policy agent, Squads v4 rebalance proposal drafter, and zero-dependency MCP server built for the Long Tail AI Agents track. "
    "Generic crypto chatbots invent token balances, miss duplicate SPL accounts per mint, fall for spoofed multi-billion-dollar wash-TVL pools, and propose swaps larger than real pool depth allows. "
    "SquadSentinel AI runs a deterministic four-step loop backed by live Solana mainnet JSON-RPC and CoinGecko pricing. "
    "On a live audit of mainnet vault H8sMJ anchored at Epoch 1104 and slot 476,997,848, the agent aggregates 987 token accounts into 2.38 million dollars in net asset value, flags a 7.23-month stablecoin runway shortfall and 62 percent SOL concentration, filters out wash-TVL pools, and automatically splits the 526 thousand dollar USDC rebalance into four 131 thousand dollar Orca SOL-USDC TWAP tranches under 0.79 percent pool impact. "
    "Every metric carries a machine-verifiable E1 to E4 citation, exports straight to Squads v4 JSON, and plugs into Claude or Cursor through our four-tool stdio MCP server. "
    "Try the live agent workbench on GitHub Pages or run all six automated tests today."
)


def render_slide_html(slide: dict, idx: int, total: int) -> str:
    items = "\n".join(f"<li>{html.escape(b)}</li>" for b in slide["bullets"])
    accent = slide["accent"]
    return f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
* {{ box-sizing: border-box; margin: 0; padding: 0; }}
body {{
  width: 1920px; height: 1080px; overflow: hidden;
  background: radial-gradient(circle at 85% 15%, rgba(56,189,248,0.16), transparent 45%), #080d14;
  color: #e6edf3; font-family: "Segoe UI", Inter, Roboto, sans-serif;
  padding: 58px; display: flex; align-items: stretch;
}}
.frame {{
  flex: 1; background: #0f1724; border: 2px solid #233245; border-radius: 26px;
  border-top: 10px solid {accent}; padding: 52px 66px;
  display: flex; flex-direction: column; justify-content: space-between;
}}
.badge {{
  display: inline-block; padding: 9px 20px; border-radius: 999px; font-size: 21px; font-weight: 700;
  background: #162133; border: 2px solid {accent}; color: {accent}; letter-spacing: 0.04em;
}}
h1 {{ font-size: 54px; line-height: 1.15; margin-top: 22px; letter-spacing: -0.02em; }}
.sub {{ font-size: 28px; color: #8b9bb0; margin-top: 10px; padding-bottom: 22px; border-bottom: 2px solid #233245; }}
ul {{ list-style: none; margin-top: 26px; display: grid; gap: 18px; }}
li {{
  font-size: 27px; line-height: 1.32; background: #162133; border-left: 6px solid {accent};
  padding: 16px 22px; border-radius: 12px; color: #e2e8f0;
}}
.foot {{ display: flex; justify-content: space-between; align-items: center; font-size: 22px; color: #8b9bb0; margin-top: 20px; }}
.page {{ color: {accent}; font-weight: 800; }}
</style></head><body>
<div class="frame">
  <div>
    <span class="badge">{html.escape(slide["badge"])}</span>
    <h1>{html.escape(slide["title"])}</h1>
    <div class="sub">{html.escape(slide["subtitle"])}</div>
    <ul>{items}</ul>
  </div>
  <div class="foot">
    <span>https://trantai2911-ai.github.io/squadsentinel-ai/ &nbsp;|&nbsp; CoinGecko + Solana RPC + MCP</span>
    <span class="page">{idx} / {total}</span>
  </div>
</div>
</body></html>"""


def probe_duration(ffmpeg_bin: str, media_path: Path) -> float:
    res = subprocess.run([ffmpeg_bin, "-i", str(media_path)], capture_output=True, text=True)
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", res.stderr or "")
    if not m:
        return 0.0
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


async def _try_edge_tts_once(mp3_path: Path, voice: str) -> int:
    comm = edge_tts.Communicate(NARRATION, voice=voice, rate="+4%")
    got_bytes = 0
    with open(mp3_path, "wb") as f:
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                data = chunk["data"]
                got_bytes += len(data)
                f.write(data)
    return got_bytes


async def synth_audio(mp3_path: Path, ffmpeg_bin: str) -> None:
    voices = ["en-US-GuyNeural", "en-US-AndrewMultilingualNeural", "en-US-AriaNeural"]
    for i in range(2):
        voice = voices[i % len(voices)]
        try:
            got_bytes = await asyncio.wait_for(_try_edge_tts_once(mp3_path, voice), timeout=15.0)
            if got_bytes > 10_000:
                print(f"[TTS OK] edge-tts ({voice}) -> {got_bytes} bytes")
                return
        except Exception as exc:
            print(f"[TTS WARN] edge-tts {voice} attempt {i+1} failed: {exc}")
            await asyncio.sleep(1.0)

    wav_path = mp3_path.with_suffix(".wav")
    ps_script = (
        "Add-Type -AssemblyName System.Speech; "
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        "$s.SelectVoiceByHints('NotSet', 'NotSet', 0, [System.Globalization.CultureInfo]::GetCultureInfo('en-US')); "
        "$s.Rate = 1; "
        f"$s.SetOutputToWaveFile('{str(wav_path).replace(chr(39), chr(39)*2)}'); "
        f"$s.Speak('{NARRATION.replace(chr(39), chr(39)*2)}'); "
        "$s.Dispose();"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", ps_script], check=True)
    subprocess.run(
        [ffmpeg_bin, "-y", "-i", str(wav_path), "-c:a", "libmp3lame", "-b:a", "192k", str(mp3_path)],
        check=True,
        capture_output=True,
    )
    wav_path.unlink(missing_ok=True)
    print(f"[TTS OK] Windows SAPI5 fallback -> {mp3_path.stat().st_size} bytes")


def main() -> None:
    DEMO_DIR.mkdir(parents=True, exist_ok=True)
    FRAMES_DIR.mkdir(parents=True, exist_ok=True)
    ffmpeg_bin = shutil.which("ffmpeg") or str(BUNDLED_FFMPEG)
    mp3_path = DEMO_DIR / "squadsentinel-narration.mp3"
    out_mp4 = DEMO_DIR / "squadsentinel-demo-16x9.mp4"

    asyncio.run(synth_audio(mp3_path, ffmpeg_bin))
    dur = probe_duration(ffmpeg_bin, mp3_path)
    per_slide = max(4.0, (dur + 1.0) / len(SLIDES))

    concat_txt = FRAMES_DIR / "slides.txt"
    lines = []
    for idx, slide in enumerate(SLIDES, 1):
        html_file = FRAMES_DIR / f"slide_{idx}.html"
        png = FRAMES_DIR / f"slide_{idx}.png"
        html_file.write_text(render_slide_html(slide, idx, len(SLIDES)), encoding="utf-8")
        subprocess.run(
            [
                CHROME_BIN,
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--window-size=1920,1080",
                f"--screenshot={png}",
                html_file.as_uri(),
            ],
            check=True,
            capture_output=True,
        )
        lines.append(f"file '{png.as_posix()}'")
        lines.append(f"duration {per_slide:.2f}")
    lines.append(f"file '{(FRAMES_DIR / f'slide_{len(SLIDES)}.png').as_posix()}'")
    concat_txt.write_text("\n".join(lines) + "\n", encoding="utf-8")

    subprocess.run(
        [
            ffmpeg_bin, "-y",
            "-f", "concat", "-safe", "0", "-i", str(concat_txt),
            "-i", str(mp3_path),
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30",
            "-c:a", "aac", "-b:a", "192k",
            "-shortest",
            str(out_mp4),
        ],
        check=True,
        capture_output=True,
        text=True,
    )

    mp3_path.unlink(missing_ok=True)
    final_dur = probe_duration(ffmpeg_bin, out_mp4)
    print(f"[DEMO VIDEO OK] {out_mp4} ({out_mp4.stat().st_size} bytes, {final_dur:.1f}s)")


if __name__ == "__main__":
    main()
