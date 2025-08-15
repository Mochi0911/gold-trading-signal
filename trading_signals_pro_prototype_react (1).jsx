import React, { useMemo, useState, useRef } from "react";
import { motion } from "framer-motion";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Download, Upload, Settings, Play, LineChart as LineChartIcon, ShieldCheck } from "lucide-react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  AreaChart,
  Area,
  ReferenceDot,
} from "recharts";

// ==========================
// Utility helpers
// ==========================
function parseCSV(text) {
  // Expect headers: date,open,high,low,close,volume
  const lines = text.trim().split(/\r?\n/);
  const headers = lines[0].split(/,|\t/).map((h) => h.trim().toLowerCase());
  const idx = {
    date: headers.findIndex((h) => h.includes("date")),
    open: headers.findIndex((h) => h.includes("open")),
    high: headers.findIndex((h) => h.includes("high")),
    low: headers.findIndex((h) => h.includes("low")),
    close: headers.findIndex((h) => h.includes("close")),
    volume: headers.findIndex((h) => h.includes("vol")),
  };
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(/,|\t/);
    if (cols.length < 5) continue;
    rows.push({
      date: cols[idx.date] ? cols[idx.date].trim() : String(i),
      open: parseFloat(cols[idx.open]),
      high: parseFloat(cols[idx.high]),
      low: parseFloat(cols[idx.low]),
      close: parseFloat(cols[idx.close]),
      volume: idx.volume >= 0 ? parseFloat(cols[idx.volume]) : null,
    });
  }
  return rows.filter((r) => [r.open, r.high, r.low, r.close].every((v) => Number.isFinite(v)));
}

function SMA(values, period) {
  const out = Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function EMA(values, period) {
  const k = 2 / (period + 1);
  const out = Array(values.length).fill(null);
  let ema = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (ema == null) {
      // seed with SMA of first period
      if (i >= period - 1) {
        let sum = 0;
        for (let j = i - period + 1; j <= i; j++) sum += values[j];
        ema = sum / period;
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

function RSIArr(values, period = 14) {
  const out = Array(values.length).fill(null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up;
      loss += down;
      if (i === period) {
        let rs = loss === 0 ? 100 : gain / loss;
        out[i] = 100 - 100 / (1 + rs);
      }
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
      const rs = loss === 0 ? 100 : gain / loss;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

function MACD(values, fast = 12, slow = 26, signal = 9) {
  const emaFast = EMA(values, fast);
  const emaSlow = EMA(values, slow);
  const macd = values.map((_, i) => (emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null));
  const sig = EMA(macd.map((v) => (v == null ? 0 : v)), signal);
  const hist = macd.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null));
  return { macd, signal: sig, hist };
}

function ATR(ohlc, period = 14) {
  const out = Array(ohlc.length).fill(null);
  let trSum = 0;
  for (let i = 0; i < ohlc.length; i++) {
    const p = ohlc[i];
    if (!p) continue;
    const prevClose = i > 0 ? ohlc[i - 1].close : p.close;
    const tr = Math.max(p.high - p.low, Math.abs(p.high - prevClose), Math.abs(p.low - prevClose));
    if (i < period) {
      trSum += tr;
      if (i === period - 1) out[i] = trSum / period;
    } else if (i >= period) {
      out[i] = (out[i - 1] * (period - 1) + tr) / period;
    }
  }
  return out;
}

function Bollinger(values, period = 20, mult = 2) {
  const sma = SMA(values, period);
  const out = values.map((v, i) => {
    if (i < period - 1) return { mid: null, upper: null, lower: null };
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) variance += Math.pow(values[j] - sma[i], 2);
    const std = Math.sqrt(variance / period);
    return { mid: sma[i], upper: sma[i] + mult * std, lower: sma[i] - mult * std };
  });
  return out;
}

// ==========================
// Strategy / Signals
// ==========================
function buildSignals(data, params) {
  const closes = data.map((d) => d.close);
  const emaFast = EMA(closes, params.emaFast);
  const emaSlow = EMA(closes, params.emaSlow);
  const rsi = RSIArr(closes, params.rsiPeriod);
  const { macd, signal } = MACD(closes, params.macdFast, params.macdSlow, params.macdSignal);
  const bb = Bollinger(closes, params.bbPeriod, params.bbMult);

  const signals = data.map((d, i) => {
    let votes = 0;
    let maxVotes = 0;

    // EMA crossover
    if (emaFast[i] != null && emaSlow[i] != null) {
      maxVotes += params.wEMA;
      const bull = emaFast[i] > emaSlow[i];
      const bear = emaFast[i] < emaSlow[i];
      if (bull) votes += params.wEMA; else if (bear) votes -= params.wEMA;
    }

    // RSI
    if (rsi[i] != null) {
      maxVotes += params.wRSI;
      if (rsi[i] < params.rsiBuy) votes += params.wRSI;
      else if (rsi[i] > params.rsiSell) votes -= params.wRSI;
    }

    // MACD cross
    if (macd[i] != null && signal[i] != null) {
      maxVotes += params.wMACD;
      const bull = macd[i] > signal[i];
      const bear = macd[i] < signal[i];
      if (bull) votes += params.wMACD; else if (bear) votes -= params.wMACD;
    }

    // Bollinger mean reversion
    if (bb[i]?.upper != null) {
      maxVotes += params.wBB;
      if (d.low <= bb[i].lower) votes += params.wBB;
      else if (d.high >= bb[i].upper) votes -= params.wBB;
    }

    const confidence = maxVotes ? Math.round(((votes + maxVotes) / (2 * maxVotes)) * 100) : 50;
    let signalType = "HOLD";
    if (votes > 0 && confidence >= params.minConfidence) signalType = "BUY";
    if (votes < 0 && 100 - confidence >= params.minConfidence) signalType = "SELL";

    return {
      ...d,
      emaFast: emaFast[i],
      emaSlow: emaSlow[i],
      rsi: rsi[i],
      macd: macd[i],
      macdSignal: signal[i],
      bbMid: bb[i]?.mid ?? null,
      bbUpper: bb[i]?.upper ?? null,
      bbLower: bb[i]?.lower ?? null,
      vote: votes,
      confidence,
      signal: signalType,
    };
  });

  return signals;
}

// ==========================
// Backtester (long-only, single position)
// ==========================
function backtest(rows, params) {
  const startEquity = params.startEquity;
  let equity = startEquity;
  let peak = startEquity;
  let maxDD = 0;
  let position = null; // { entry, size, stop, take, entryIdx }
  let trades = [];
  const equityCurve = [];

  const atrArr = ATR(rows, params.atrPeriod);

  for (let i = 0; i < rows.length; i++) {
    const d = rows[i];

    // process exits first (stop/target intrabar)
    if (position) {
      let exitPrice = null;
      let reason = null;
      if (params.useStops) {
        if (d.low <= position.stop) {
          exitPrice = position.stop;
          reason = "SL";
        } else if (d.high >= position.take) {
          exitPrice = position.take;
          reason = "TP";
        }
      }
      if (!exitPrice && (d.signal === "SELL")) {
        exitPrice = d.close;
        reason = "Signal";
      }
      if (exitPrice != null) {
        const pnl = (exitPrice - position.entry) * position.size;
        equity += pnl;
        trades.push({ entryIdx: position.entryIdx, exitIdx: i, entry: position.entry, exit: exitPrice, pnl, reason });
        position = null;
      }
    }

    // entries
    if (!position && d.signal === "BUY" && (!params.oneTradePerSignal || !trades.length || trades[trades.length-1].exitIdx !== i)) {
      const riskPerTrade = equity * params.riskPct;
      const atr = atrArr[i] ?? (d.high - d.low);
      const stop = params.stopATRMult ? d.close - params.stopATRMult * atr : d.close * (1 - params.stopPct);
      const take = params.takeATRMult ? d.close + params.takeATRMult * atr : d.close * (1 + params.takePct);
      const riskPerShare = Math.max(d.close - stop, 0.01);
      const size = Math.max(Math.floor(riskPerTrade / riskPerShare), 1);
      position = { entry: d.close, size, stop, take, entryIdx: i };
    }

    // mark-to-market
    const dailyReturn = position ? (rows[i].close - rows[i === 0 ? 0 : i - 1].close) * position.size / equity : 0;
    equityCurve.push({ idx: i, date: d.date, equity });
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak;
    if (dd > maxDD) maxDD = dd;
  }

  const totalReturn = (equity - startEquity) / startEquity;
  const wins = trades.filter((t) => t.pnl > 0);
  const winRate = trades.length ? wins.length / trades.length : 0;
  const avgWin = wins.length ? wins.reduce((a, b) => a + b.pnl, 0) / wins.length : 0;
  const losses = trades.filter((t) => t.pnl <= 0);
  const avgLoss = losses.length ? losses.reduce((a, b) => a + b.pnl, 0) / losses.length : 0;

  return { equityCurve, trades, summary: { startEquity, endEquity: equity, totalReturn, maxDD, tradesCount: trades.length, winRate, avgWin, avgLoss } };
}

// ==========================
// Main App Component
// ==========================
export default function TradingSignalsPro() {
  const [rows, setRows] = useState([]);
  const [live, setLive] = useState({
    provider: "twelvedata", // 'twelvedata' (recommended free) or 'alpha'
    apiKey: "",
    symbol: "XAU/USD",
    interval: "1min", // 1min | 5min
    autoRefresh: true,
    refreshSec: 15,
  });
  const [params, setParams] = useState({
    emaFast: 9,
    emaSlow: 21,
    rsiPeriod: 14,
    rsiBuy: 35,
    rsiSell: 65,
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
    bbPeriod: 20,
    bbMult: 2,
    minConfidence: 60,
    wEMA: 3,
    wRSI: 2,
    wMACD: 3,
    wBB: 1,
    // risk
    startEquity: 10000,
    riskPct: 0.01,
    useStops: true,
    atrPeriod: 14,
    stopATRMult: 1.5,
    takeATRMult: 3,
    stopPct: 0.02,
    takePct: 0.04,
    oneTradePerSignal: true,
  });

  const fileRef = useRef(null);

  const enriched = useMemo(() => (rows.length ? buildSignals(rows, params) : []), [rows, params]);
  const bt = useMemo(() => (enriched.length ? backtest(enriched, params) : null), [enriched, params]);

  const buyDots = useMemo(() => enriched.filter((d) => d.signal === "BUY"), [enriched]);
  const sellDots = useMemo(() => enriched.filter((d) => d.signal === "SELL"), [enriched]);

  function handleFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = String(ev.target?.result || "");
      const parsed = parseCSV(text);
      setRows(parsed);
    };
    reader.readAsText(file);
  }

  // --- LIVE DATA FETCHERS ---
  async function fetchTwelveData(symbol, interval, apiKey) {
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=500&format=JSON&apikey=${apiKey}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json || !json.values) throw new Error(json?.message || "No values from Twelve Data");
    const values = json.values.slice().reverse();
    return values.map((v, i) => ({
      date: v.datetime,
      open: parseFloat(v.open),
      high: parseFloat(v.high),
      low: parseFloat(v.low),
      close: parseFloat(v.close),
      volume: v.volume ? parseFloat(v.volume) : null,
    }));
  }

  async function fetchAlpha(symbol, interval, apiKey) {
    // Alpha Vantage FX_INTRADAY works for currency pairs like EUR/USD; for XAU/USD availability may vary.
    const map = { "1min": "1min", "5min": "5min" };
    const fn = `FX_INTRADAY&from_symbol=${encodeURIComponent(symbol.split("/")[0])}&to_symbol=${encodeURIComponent(symbol.split("/")[1])}`;
    const url = `https://www.alphavantage.co/query?function=${fn}&interval=${map[interval]}&outputsize=compact&apikey=${apiKey}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const key = Object.keys(json).find((k) => k.includes("Time Series"));
    if (!key) throw new Error(json?.Note || json?.Information || "No time series from Alpha Vantage");
    const entries = Object.entries(json[key]).slice().reverse();
    return entries.map(([dt, o]) => ({
      date: dt,
      open: parseFloat(o["1. open"]) ,
      high: parseFloat(o["2. high"]) ,
      low: parseFloat(o["3. low"]) ,
      close: parseFloat(o["4. close"]) ,
      volume: null,
    }));
  }

  async function loadLive() {
    try {
      if (!live.apiKey) throw new Error("Enter API key in Settings");
      let data = [];
      if (live.provider === "twelvedata") {
        data = await fetchTwelveData(live.symbol, live.interval, live.apiKey);
      } else if (live.provider === "alpha") {
        data = await fetchAlpha(live.symbol, live.interval, live.apiKey);
      }
      setRows(data);
    } catch (e) {
      console.error(e);
      alert(`Live data error: ${e.message}`);
    }
  }

  React.useEffect(() => {
    let timer;
    if (live.autoRefresh) {
      loadLive();
      timer = setInterval(loadLive, Math.max(5, live.refreshSec) * 1000);
    }
    return () => timer && clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.provider, live.symbol, live.interval, live.apiKey, live.autoRefresh, live.refreshSec]);

  function downloadCSV() {
    if (!enriched.length) return;
    const headers = [
      "date","open","high","low","close","volume","signal","confidence","emaFast","emaSlow","rsi","macd","macdSignal","bbMid","bbUpper","bbLower"
    ];
    const body = enriched.map((d) => headers.map((h) => d[h] ?? "").join(",")).join("
");
    const blob = new Blob([headers.join(",") + "
" + body], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "signals.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  function exampleData() {
    // generate synthetic trending + noisy data for demo
    const out = [];
    let price = 100;
    for (let i = 0; i < 300; i++) {
      const drift = Math.sin(i / 30) * 0.3 + (i > 150 ? 0.05 : 0.02);
      const noise = (Math.random() - 0.5) * 2;
      const ret = drift + noise * 0.8;
      const open = price;
      const close = Math.max(1, open * (1 + ret / 100));
      const high = Math.max(open, close) * (1 + Math.random() * 0.005);
      const low = Math.min(open, close) * (1 - Math.random() * 0.005);
      price = close;
      out.push({
        date: `T${String(i + 1).padStart(3, "0")}`,
        open: +open.toFixed(2),
        high: +high.toFixed(2),
        low: +low.toFixed(2),
        close: +close.toFixed(2),
        volume: Math.floor(1000 + Math.random() * 500),
      });
    }
    setRows(out);
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <header className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Trading Signals Pro — Live XAU/USD</h1>
            <p className="text-slate-600">Live or CSV OHLC ➜ tuned signals (EMA/RSI/MACD/BB) ➜ backtest & equity curve. <span className="font-semibold">Educational use; not financial advice.</span></p>
          </div>
          <div className="flex gap-2">
            <Button onClick={exampleData} variant="secondary" className="rounded-2xl"><LineChartIcon className="mr-2 h-4 w-4"/>Demo Data</Button>
            <Button onClick={downloadCSV} className="rounded-2xl"><Download className="mr-2 h-4 w-4"/>Export Signals</Button>
          </div>
        </header>

        {/* Live settings */}
        <Card className="shadow-sm rounded-2xl">
          <CardContent className="p-4 md:p-6 grid md:grid-cols-4 gap-4">
            <div className="col-span-4 md:col-span-1 space-y-3">
              <Label>Live Data Settings</Label>
              <div className="grid gap-2">
                <Label className="text-xs">Provider</Label>
                <select className="rounded-2xl border p-2" value={live.provider} onChange={(e)=>setLive({ ...live, provider: e.target.value })}>
                  <option value="twelvedata">Twelve Data (XAU/USD intraday)</option>
                  <option value="alpha">Alpha Vantage (FX)</option>
                </select>
                <Label className="text-xs mt-2">API Key</Label>
                <Input placeholder="Enter API key" value={live.apiKey} onChange={(e)=>setLive({ ...live, apiKey: e.target.value })} className="rounded-2xl"/>
                <Label className="text-xs mt-2">Symbol</Label>
                <Input value={live.symbol} onChange={(e)=>setLive({ ...live, symbol: e.target.value })} className="rounded-2xl"/>
                <Label className="text-xs mt-2">Interval</Label>
                <select className="rounded-2xl border p-2" value={live.interval} onChange={(e)=>setLive({ ...live, interval: e.target.value })}>
                  <option value="1min">1 Minute</option>
                  <option value="5min">5 Minutes</option>
                </select>
                <div className="flex items-center gap-2 mt-2">
                  <Switch checked={live.autoRefresh} onCheckedChange={(v)=>setLive({ ...live, autoRefresh: v })}/>
                  <Label>Auto-refresh</Label>
                </div>
                <div>
                  <Label className="text-xs">Refresh (sec)</Label>
                  <Input type="number" value={live.refreshSec} onChange={(e)=>setLive({ ...live, refreshSec: +e.target.value })} className="rounded-2xl"/>
                </div>
                <Button onClick={loadLive} className="rounded-2xl mt-2"><Play className="mr-2 h-4 w-4"/>Fetch Now</Button>
              </div>
              <div className="flex items-center gap-2 mt-3">
                <ShieldCheck className="h-4 w-4"/>
                <span className="text-xs text-slate-500">Free tiers often have rate limits & slight delays.</span>
              </div>
            </div>

            {/* Strategy params (same as before) */}
            <div className="col-span-4 md:col-span-3 grid grid-cols-2 lg:grid-cols-4 gap-3">
              {/* Indicator params */}
              <div>
                <Label>EMA Fast</Label>
                <Input type="number" value={params.emaFast}
                       onChange={(e)=>setParams({...params, emaFast:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>EMA Slow</Label>
                <Input type="number" value={params.emaSlow}
                       onChange={(e)=>setParams({...params, emaSlow:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>RSI Period</Label>
                <Input type="number" value={params.rsiPeriod}
                       onChange={(e)=>setParams({...params, rsiPeriod:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>RSI Buy &lt;</Label>
                <Input type="number" value={params.rsiBuy}
                       onChange={(e)=>setParams({...params, rsiBuy:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>RSI Sell &gt;</Label>
                <Input type="number" value={params.rsiSell}
                       onChange={(e)=>setParams({...params, rsiSell:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>BB Period</Label>
                <Input type="number" value={params.bbPeriod}
                       onChange={(e)=>setParams({...params, bbPeriod:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>BB Mult</Label>
                <Input type="number" step="0.1" value={params.bbMult}
                       onChange={(e)=>setParams({...params, bbMult:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Min Confidence %</Label>
                <Input type="number" value={params.minConfidence}
                       onChange={(e)=>setParams({...params, minConfidence:+e.target.value})} className="rounded-2xl"/>
              </div>

              {/* Weights */}
              <div>
                <Label>Weight EMA</Label>
                <Input type="number" value={params.wEMA}
                       onChange={(e)=>setParams({...params, wEMA:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Weight RSI</Label>
                <Input type="number" value={params.wRSI}
                       onChange={(e)=>setParams({...params, wRSI:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Weight MACD</Label>
                <Input type="number" value={params.wMACD}
                       onChange={(e)=>setParams({...params, wMACD:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Weight BB</Label>
                <Input type="number" value={params.wBB}
                       onChange={(e)=>setParams({...params, wBB:+e.target.value})} className="rounded-2xl"/>
              </div>

              {/* Risk */}
              <div>
                <Label>Start Equity</Label>
                <Input type="number" value={params.startEquity}
                       onChange={(e)=>setParams({...params, startEquity:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Risk % per Trade</Label>
                <Input type="number" step="0.001" value={params.riskPct}
                       onChange={(e)=>setParams({...params, riskPct:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div className="flex items-center gap-2 mt-6">
                <Switch checked={params.useStops} onCheckedChange={(v)=>setParams({...params, useStops: v})}/>
                <Label>Use SL/TP</Label>
              </div>
              <div>
                <Label>ATR Period</Label>
                <Input type="number" value={params.atrPeriod}
                       onChange={(e)=>setParams({...params, atrPeriod:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Stop ATR x</Label>
                <Input type="number" step="0.1" value={params.stopATRMult}
                       onChange={(e)=>setParams({...params, stopATRMult:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Take ATR x</Label>
                <Input type="number" step="0.1" value={params.takeATRMult}
                       onChange={(e)=>setParams({...params, takeATRMult:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Alt Stop %</Label>
                <Input type="number" step="0.001" value={params.stopPct}
                       onChange={(e)=>setParams({...params, stopPct:+e.target.value})} className="rounded-2xl"/>
              </div>
              <div>
                <Label>Alt Take %</Label>
                <Input type="number" step="0.001" value={params.takePct}
                       onChange={(e)=>setParams({...params, takePct:+e.target.value})} className="rounded-2xl"/>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Price & Signals Chart */}
        <Card className="shadow-sm rounded-2xl">
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center gap-2 mb-2">
              <LineChartIcon className="h-5 w-5"/>
              <h2 className="text-xl font-semibold">Price & Signals</h2>
            </div>
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={enriched} margin={{ top: 10, right: 20, bottom: 0, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" hide={false}/>
                  <YAxis domain={["dataMin", "dataMax"]}/>
                  <Tooltip />
                  <Line type="monotone" dataKey="close" dot={false} strokeWidth={1.2} />
                  <Line type="monotone" dataKey="emaFast" dot={false} strokeWidth={1} />
                  <Line type="monotone" dataKey="emaSlow" dot={false} strokeWidth={1} />
                  {buyDots.map((d, idx) => (
                    <ReferenceDot key={`b-${idx}`} x={d.date} y={d.close} r={3} ifOverflow="extendDomain" />
                  ))}
                  {sellDots.map((d, idx) => (
                    <ReferenceDot key={`s-${idx}`} x={d.date} y={d.close} r={3} ifOverflow="extendDomain" />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* RSI & MACD */}
        <div className="grid md:grid-cols-2 gap-4">
          <Card className="shadow-sm rounded-2xl">
            <CardContent className="p-4 md:p-6">
              <h3 className="font-semibold mb-2">RSI</h3>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={enriched} margin={{ top: 10, right: 20, bottom: 0, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" hide/>
                    <YAxis domain={[0,100]}/>
                    <Tooltip />
                    <Line type="monotone" dataKey="rsi" dot={false} strokeWidth={1} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
          <Card className="shadow-sm rounded-2xl">
            <CardContent className="p-4 md:p-6">
              <h3 className="font-semibold mb-2">MACD</h3>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={enriched} margin={{ top: 10, right: 20, bottom: 0, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" hide/>
                    <YAxis/>
                    <Tooltip />
                    <Line type="monotone" dataKey="macd" dot={false} strokeWidth={1} />
                    <Line type="monotone" dataKey="macdSignal" dot={false} strokeWidth={1} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Equity Curve & Stats */}
        <Card className="shadow-sm rounded-2xl">
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center gap-2 mb-2">
              <Play className="h-5 w-5"/>
              <h2 className="text-xl font-semibold">Backtest — Equity Curve</h2>
            </div>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={bt?.equityCurve || []} margin={{ top: 10, right: 20, bottom: 0, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date"/>
                  <YAxis domain={["dataMin", "dataMax"]}/>
                  <Tooltip />
                  <Area type="monotone" dataKey="equity" strokeWidth={1} />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            {bt && (
              <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mt-4">
                <Stat label="Start Equity" value={`$${bt.summary.startEquity.toFixed(2)}`}/>
                <Stat label="End Equity" value={`$${bt.summary.endEquity.toFixed(2)}`}/>
                <Stat label="Total Return" value={`${(bt.summary.totalReturn*100).toFixed(2)}%`}/>
                <Stat label="Max Drawdown" value={`${(bt.summary.maxDD*100).toFixed(2)}%`}/>
                <Stat label="# Trades" value={bt.summary.tradesCount}/>
                <Stat label="Win Rate" value={`${(bt.summary.winRate*100).toFixed(1)}%`}/>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Signals table (compact) */}
        <Card className="shadow-sm rounded-2xl">
          <CardContent className="p-4 md:p-6">
            <h3 className="font-semibold mb-3">Recent Signals</h3>
            <div className="max-h-64 overflow-auto rounded-2xl border">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 sticky top-0">
                  <tr>
                    {['Date','Close','Signal','Conf%','RSI','MACD','EMA(f/s)'].map(h=> (
                      <th key={h} className="text-left px-3 py-2">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {enriched.slice(-100).reverse().map((d, idx)=> (
                    <tr key={idx} className="border-t">
                      <td className="px-3 py-1">{d.date}</td>
                      <td className="px-3 py-1">{d.close?.toFixed?.(2)}</td>
                      <td className="px-3 py-1 font-semibold">{d.signal}</td>
                      <td className="px-3 py-1">{d.confidence}</td>
                      <td className="px-3 py-1">{d.rsi?.toFixed?.(1)}</td>
                      <td className="px-3 py-1">{d.macd?.toFixed?.(3)}</td>
                      <td className="px-3 py-1">{d.emaFast?.toFixed?.(2)} / {d.emaSlow?.toFixed?.(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <footer className="text-xs text-slate-500 text-center pt-2">
          Built for educational use. Past performance does not guarantee future results. Consider transaction costs, slippage, latency and market regime changes.
        </footer>
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl bg-slate-50 p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-semibold">{String(value)}</div>
    </motion.div>
  );
}
