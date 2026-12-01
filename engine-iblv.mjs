// Native JavaScript engine for the "IBLV Liquidity Sweep" Pine v6 indicator.
// It is a bar-by-bar copy of the Pine logic (same order of operations, same na rules)
// so the platform can run it on 2000 bars in a few milliseconds instead of PineTS.
// The script's input values are read from the saved source, so per-pair input edits apply.
import { createHash } from "crypto";

// Fingerprint of the IBLV source with comments, whitespace and input defaults removed.
export const IBLV_FP = "46bd73240a4d2e959c8c6cdebde2f75414405174";

export function iblvFingerprint(src) {
  const lines = String(src).replace(/\r/g, "").split("\n")
    .map(s => s.replace(/\/\/.*$/, ""))
    .map(s => s.replace(/(=\s*input(?:\.\w+)?\s*\()\s*("(?:[^"\\]|\\.)*"|[^,)]+)/, "$1#"))
    .map(s => s.replace(/\s+/g, ""))
    .filter(Boolean);
  return createHash("sha1").update(lines.join("\n")).digest("hex");
}

const fpCache = new Map();
export function isIBLV(src) {
  if (fpCache.has(src)) return fpCache.get(src);
  const ok = iblvFingerprint(src) === IBLV_FP;
  if (fpCache.size > 50) fpCache.delete(fpCache.keys().next().value);
  fpCache.set(src, ok);
  return ok;
}

export const IBLV_DEFAULTS = {
  tz: "America/New_York", tradeStartH: 9, tradeStartM: 30, tradeEndH: 10, tradeEndM: 30,
  useWindow: true, flatH: 10, flatM: 35, maxTrades: 2, stopAfterWin: true,
  useON: true, usePM: true, usePD: false, useSwing: true, pivLen: 5, swingAge: 240,
  useZones: true, zoneTF: 30, zoneMaxAge: 720, impMult: 1.8, baseMax: 0.5,
  useRound: false, roundStep: 50.0, mergePts: 2.0,
  maxSweepBars: 10, minPen: 0.5, volLen: 20, volMult: 1.2, minBody: 0.35,
  slBuffer: 5.0, slRound: 5.0, maxStop: 40.0, riskUSD: 500.0, pvBig: 20.0, pvMicro: 2.0,
  tp1MinR: 1.5, tp2MinR: 3.0, fbTP1R: 2.0, fbTP2R: 4.0, useAdd: true, addLen: 5,
  beAfter: 20.0, trailLen: 3, trailBuf: 1.0, showLevels: true,
};

export function iblvInputs(src) {
  const p = { ...IBLV_DEFAULTS };
  for (const line of String(src).split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\s*=\s*input(?:\.\w+)?\s*\(\s*("(?:[^"\\]|\\.)*"|[^,)]+)/);
    if (!m || !(m[1] in IBLV_DEFAULTS)) continue;
    const raw = m[2].trim(), d = IBLV_DEFAULTS[m[1]];
    if (typeof d === "boolean") p[m[1]] = raw === "true";
    else if (typeof d === "string") p[m[1]] = raw.replace(/^"|"$/g, "");
    else { const v = Number(raw); if (Number.isFinite(v)) p[m[1]] = v; }
  }
  return p;
}

// ---------- Pine helpers ----------
const na = v => v === undefined || v === null || Number.isNaN(v);
const gt = (a, b) => !na(a) && !na(b) && a > b;
const lt = (a, b) => !na(a) && !na(b) && a < b;
const ge = (a, b) => !na(a) && !na(b) && a >= b;
const le = (a, b) => !na(a) && !na(b) && a <= b;
const max = (a, b) => (na(a) || na(b) ? NaN : Math.max(a, b));
const min = (a, b) => (na(a) || na(b) ? NaN : Math.min(a, b));
const roundUp = (x, step) => (step > 0 ? Math.ceil(x / step) * step : x);
const roundDn = (x, step) => (step > 0 ? Math.floor(x / step) * step : x);

// Local hour/minute/day-of-week in a time zone (offsets change on whole UTC hours).
function tzClock(tz) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const cache = new Map();
  return t => {
    const hourKey = Math.floor(t / 3600000);
    let off = cache.get(hourKey);
    if (off === undefined) {
      const base = hourKey * 3600000;
      const parts = Object.fromEntries(fmt.formatToParts(new Date(base)).map(x => [x.type, x.value]));
      const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
      off = local - base;
      cache.set(hourKey, off);
    }
    const d = new Date(t + off);
    return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), dow: d.getUTCDay() + 1 };
  };
}

// ta.pivothigh / ta.pivotlow (TradingView tie rule: equal left bar allowed, equal right bar not)
function pivots(src, left, right, isHigh) {
  const out = new Array(src.length).fill(NaN);
  for (let i = left + right; i < src.length; i++) {
    const pv = src[i - right];
    if (na(pv)) continue;
    let ok = true;
    for (let j = 1; j <= left; j++) {
      const v = src[i - right - j];
      if (na(v)) break;
      if (isHigh ? v > pv : v < pv) { ok = false; break; }
    }
    if (ok) for (let j = 1; j <= right; j++) {
      const v = src[i - right + j];
      if (na(v)) break;
      if (isHigh ? v >= pv : v <= pv) { ok = false; break; }
    }
    if (ok) out[i] = pv;
  }
  return out;
}

function rollExtreme(src, len, isMax) {
  const out = new Array(src.length).fill(NaN);
  for (let i = len - 1; i < src.length; i++) {
    let m = src[i];
    for (let j = 1; j < len; j++) m = isMax ? Math.max(m, src[i - j]) : Math.min(m, src[i - j]);
    out[i] = m;
  }
  return out;
}

function sma(src, len) {
  const out = new Array(src.length).fill(NaN);
  for (let i = len - 1; i < src.length; i++) {
    let s = 0;
    for (let j = 0; j < len; j++) s += src[i - j];
    out[i] = s / len;
  }
  return out;
}

export function runIBLV(candles, P = IBLV_DEFAULTS) {
  const t0 = Date.now();
  const n = candles.length;
  const O = candles.map(c => +c.open), H = candles.map(c => +c.high), L_ = candles.map(c => +c.low);
  const C = candles.map(c => +c.close), V = candles.map(c => +c.volume), T = candles.map(c => +c.openTime);
  const clock = tzClock(P.tz);
  const at = (arr, i) => (i >= 0 ? arr[i] : NaN);

  const tradeStart = P.tradeStartH * 60 + P.tradeStartM;
  const tradeEnd = P.tradeEndH * 60 + P.tradeEndM;
  const flatAt = P.flatH * 60 + P.flatM;
  const rthStart = 570, rthEnd = 960, onStart = 1080, pmStart = 480;

  const ph = pivots(H, P.pivLen, P.pivLen, true);
  const pl = pivots(L_, P.pivLen, P.pivLen, false);
  const volAvg = sma(V, P.volLen);
  const hiNs = rollExtreme(H, P.trailLen, true);
  const loNs = rollExtreme(L_, P.trailLen, false);
  const microLos = rollExtreme(L_, P.addLen, false);
  const microHis = rollExtreme(H, P.addLen, true);

  const names = ["TVX_SIGNAL", "ENTRY", "SL", "TP1", "TP2", "RISK_PTS", "NQ", "MNQ", "RR1", "RR2", "LEVEL", "SCORE", "EV_PRICE", "ROUGE", "IBLV_EVENT", "ONH", "ONL", "PMH", "PML", "PDH", "PDL", "POS_ENTRY", "POS_SL", "POS_TP1", "POS_TP2"];
  const plots = Object.fromEntries(names.map(k => [k, new Array(n)]));
  const put = (k, i, v) => { plots[k][i] = { time: T[i], value: na(v) || !Number.isFinite(v) ? null : v }; };

  // var state
  let onHb = NaN, onLb = NaN, onBuilding = false, onH = NaN, onL = NaN;
  let pmHb = NaN, pmLb = NaN, pmBuilding = false, pmH = NaN, pmL = NaN;
  let rthHb = NaN, rthLb = NaN, rthBuilding = false, pdH = NaN, pdL = NaN;
  let swP = [], swB = [];
  let bO = [], bH = [], bL = [], bC = [];
  let curO = NaN, curH = NaN, curL = NaN, bucketFull = false;
  let zTop = [], zBot = [], zDir = [], zT = [];
  let pos = 0, eP = NaN, sl = NaN, tp1 = NaN, tp2 = NaN, risk0 = NaN;
  let added = false, tp1Hit = false, beDone = false, tradesToday = 0, wonToday = false;
  let nq0 = 0, mnq0 = 0;
  const todA = new Array(n), wkA = new Array(n);
  const avgN = 6;

  for (let bi = 0; bi < n; bi++) {
    const open = O[bi], high = H[bi], low = L_[bi], close = C[bi], volume = V[bi], time = T[bi];
    const ck = clock(time);
    const tod = ck.hour * 60 + ck.minute;
    const dow = ck.dow;
    const isWeekday = dow !== 7 && dow !== 1;
    todA[bi] = tod; wkA[bi] = isWeekday;
    const inON = tod >= onStart || tod < rthStart;
    const inPM = tod >= pmStart && tod < rthStart;
    const inRTH = tod >= rthStart && tod < rthEnd;
    const inWindow = tod >= tradeStart && tod < tradeEnd && isWeekday;
    const t1b = bi > 0 ? todA[bi - 1] : NaN;
    const prevInON = bi > 0 ? (t1b >= onStart || t1b < rthStart) : true;
    const prevInPM = bi > 0 ? (t1b >= pmStart && t1b < rthStart) : true;
    const prevInRTH = bi > 0 ? (t1b >= rthStart && t1b < rthEnd) : true;
    const prevInWindow = bi > 0 ? (t1b >= tradeStart && t1b < tradeEnd && wkA[bi - 1]) : true;
    const prevBeforeFlat = bi > 0 ? (t1b < flatAt && t1b >= tradeStart) : false;
    const windowOpen = inWindow && !prevInWindow;
    const flatNow = bi > 0 && tod >= flatAt && prevBeforeFlat;

    // ---- session levels ----
    if (bi > 0 && inON && !prevInON) { onHb = high; onLb = low; onBuilding = true; }
    else if (inON && onBuilding) { onHb = max(onHb, high); onLb = min(onLb, low); }
    if (bi > 0 && !inON && prevInON && onBuilding) { onH = onHb; onL = onLb; onBuilding = false; }
    if (bi > 0 && inON && !prevInON) { onH = NaN; onL = NaN; }

    if (bi > 0 && inPM && !prevInPM) { pmHb = high; pmLb = low; pmBuilding = true; pmH = NaN; pmL = NaN; }
    else if (inPM && pmBuilding) { pmHb = max(pmHb, high); pmLb = min(pmLb, low); }
    if (bi > 0 && !inPM && prevInPM && pmBuilding) { pmH = pmHb; pmL = pmLb; pmBuilding = false; }

    if (bi > 0 && inRTH && !prevInRTH) { rthHb = high; rthLb = low; rthBuilding = true; }
    else if (inRTH && rthBuilding) { rthHb = max(rthHb, high); rthLb = min(rthLb, low); }
    if (bi > 0 && !inRTH && prevInRTH && rthBuilding) { pdH = rthHb; pdL = rthLb; rthBuilding = false; }

    // ---- swings ----
    if (!na(ph[bi])) { swP.push(ph[bi]); swB.push(bi - P.pivLen); }
    if (!na(pl[bi])) { swP.push(pl[bi]); swB.push(bi - P.pivLen); }
    while (swB.length > 0 && bi - swB[0] > P.swingAge) { swP.shift(); swB.shift(); }
    while (swP.length > 60) { swP.shift(); swB.shift(); }

    // ---- higher-TF zones ----
    const bucket = Math.floor(time / (P.zoneTF * 60000));
    const newBucket = bi > 0 && bucket !== Math.floor(T[bi - 1] / (P.zoneTF * 60000));
    if (newBucket) {
      if (bucketFull) {
        const prevC = C[bi - 1];
        bO.push(curO); bH.push(curH); bL.push(curL); bC.push(prevC);
        if (bO.length > 50) { bO.shift(); bH.shift(); bL.shift(); bC.shift(); }
        const nz0 = zTop.length;
        if (nz0 > 0) for (let i = nz0 - 1; i >= 0; i--) {
          const dirZ = zDir[i];
          if ((dirZ === 1 && gt(prevC, zTop[i])) || (dirZ === -1 && lt(prevC, zBot[i]))) {
            zTop.splice(i, 1); zBot.splice(i, 1); zDir.splice(i, 1); zT.splice(i, 1);
          }
        }
        const nb = bO.length;
        if (nb >= avgN + 2) {
          const iO = bO[nb - 1], iC = bC[nb - 1];
          const sO = bO[nb - 2], sC = bC[nb - 2], sH = bH[nb - 2], sL = bL[nb - 2];
          let sumB = 0.0;
          for (let i = nb - 2 - avgN; i <= nb - 3; i++) sumB += Math.abs(bC[i] - bO[i]);
          const avgBody = sumB / avgN;
          const iBody = Math.abs(iC - iO), sBody = Math.abs(sC - sO);
          const isImb = gt(avgBody, 0) && ge(iBody, P.impMult * avgBody) && le(sBody, P.baseMax * iBody);
          if (isImb && gt(iC, iO) && lt(sC, sO) && gt(iC, sH)) { zTop.push(sO); zBot.push(sL); zDir.push(-1); zT.push(time); }
          if (isImb && lt(iC, iO) && gt(sC, sO) && lt(iC, sL)) { zTop.push(sH); zBot.push(sO); zDir.push(1); zT.push(time); }
          while (zTop.length > 12) { zTop.shift(); zBot.shift(); zDir.shift(); zT.shift(); }
        }
      }
      bucketFull = true;
      curO = open; curH = high; curL = low;
    } else {
      curH = max(curH, high);
      curL = min(curL, low);
    }
    while (zT.length > 0 && time - zT[0] > P.zoneMaxAge * 60000) { zTop.shift(); zBot.shift(); zDir.shift(); zT.shift(); }

    // ---- level list ----
    const lvP = [], lvS = [];
    const addLevel = p => {
      if (na(p)) return;
      let found = -1;
      for (let i = 0; i < lvP.length; i++) if (le(Math.abs(lvP[i] - p), P.mergePts)) { found = i; break; }
      if (found >= 0) lvS[found] += 1; else { lvP.push(p); lvS.push(1); }
    };
    if (P.useON) { addLevel(onH); addLevel(onL); }
    if (P.usePM) { addLevel(pmH); addLevel(pmL); }
    if (P.usePD) { addLevel(pdH); addLevel(pdL); }
    if (P.useSwing) for (let i = 0; i < swP.length; i++) addLevel(swP[i]);
    if (P.useZones) for (let i = 0; i < zTop.length; i++) { addLevel(zTop[i]); addLevel(zBot[i]); }
    if (P.useRound) {
      const base = Math.floor(close / P.roundStep) * P.roundStep;
      addLevel(base - P.roundStep); addLevel(base); addLevel(base + P.roundStep); addLevel(base + 2 * P.roundStep);
    }

    // ---- confirmation ----
    const va = volAvg[bi];
    const rng = high - low, body = Math.abs(close - open);
    const volOK = P.volMult <= 0 || (!na(va) && ge(volume, P.volMult * va));
    const bearOK = lt(close, open) && (rng > 0 && ge(body, P.minBody * rng));
    const bullOK = gt(close, open) && (rng > 0 && ge(body, P.minBody * rng));

    let shortLvl = NaN, shortExt = NaN, shortScore = 0, longLvl = NaN, longExt = NaN, longScore = 0;
    for (let i = 0; i < lvP.length; i++) {
      const L = lvP[i];
      if (lt(close, L)) {
        let k = 0;
        for (let j = 1; j <= P.maxSweepBars; j++) { if (ge(at(C, bi - j), L)) k += 1; else break; }
        if (k < P.maxSweepBars) {
          let hh = high;
          for (let j = 1; j <= k; j++) hh = max(hh, at(H, bi - j));
          const cameFromBelow = lt(at(C, bi - k - 1), L);
          if (cameFromBelow && gt(hh, L + P.minPen)) {
            if (na(shortLvl) || gt(L, shortLvl)) { shortLvl = L; shortScore = lvS[i]; }
            shortExt = na(shortExt) ? hh : max(shortExt, hh);
          }
        }
      }
      if (gt(close, L)) {
        let k2 = 0;
        for (let j = 1; j <= P.maxSweepBars; j++) { if (le(at(C, bi - j), L)) k2 += 1; else break; }
        if (k2 < P.maxSweepBars) {
          let ll = low;
          for (let j = 1; j <= k2; j++) ll = min(ll, at(L_, bi - j));
          const cameFromAbove = gt(at(C, bi - k2 - 1), L);
          if (cameFromAbove && lt(ll, L - P.minPen)) {
            if (na(longLvl) || lt(L, longLvl)) { longLvl = L; longScore = lvS[i]; }
            longExt = na(longExt) ? ll : min(longExt, ll);
          }
        }
      }
    }

    // ---- state machine ----
    if (windowOpen) { tradesToday = 0; wonToday = false; }
    let sig = 0, ev = 0, evPrice = NaN;
    const hiN = hiNs[bi], loN = loNs[bi];
    const microLo = at(microLos, bi - 1), microHi = at(microHis, bi - 1);

    if (pos !== 0) {
      let exitNow = false, win = false;
      if (pos === 1) {
        if (le(low, sl)) { exitNow = true; win = gt(sl, eP); ev = ge(sl, eP) ? 7 : 6; evPrice = sl; }
        else if (ge(high, tp2)) { exitNow = true; win = true; ev = 5; evPrice = tp2; }
      } else {
        if (ge(high, sl)) { exitNow = true; win = lt(sl, eP); ev = le(sl, eP) ? 7 : 6; evPrice = sl; }
        else if (le(low, tp2)) { exitNow = true; win = true; ev = 5; evPrice = tp2; }
      }
      if (!exitNow && flatNow) {
        exitNow = true;
        win = pos === 1 ? gt(close, eP) : lt(close, eP);
        ev = 8; evPrice = close;
      }
      if (exitNow) {
        if (win) wonToday = true;
        pos = 0;
      } else if (pos === 1) {
        if (!tp1Hit && ge(high, tp1)) { tp1Hit = true; ev = 3; sl = max(sl, eP); beDone = true; evPrice = sl; }
        if (!beDone && P.beAfter > 0 && ge(high - eP, P.beAfter)) {
          beDone = true;
          if (lt(sl, eP)) { sl = eP; if (ev === 0) { ev = 4; evPrice = sl; } }
        }
        if (tp1Hit) { const tr = loN - P.trailBuf; if (gt(tr, sl) && lt(tr, close)) sl = tr; }
        if (P.useAdd && !added && !tp1Hit && gt(close, microHi) && gt(close, eP) && gt(close, open) && volOK) {
          const newSL = roundDn(microHi - P.slBuffer, P.slRound);
          if (lt(newSL, close)) { added = true; sl = max(sl, newSL); sig = 2; evPrice = sl; }
        }
      } else {
        if (!tp1Hit && le(low, tp1)) { tp1Hit = true; ev = 3; sl = min(sl, eP); beDone = true; evPrice = sl; }
        if (!beDone && P.beAfter > 0 && ge(eP - low, P.beAfter)) {
          beDone = true;
          if (gt(sl, eP)) { sl = eP; if (ev === 0) { ev = 4; evPrice = sl; } }
        }
        if (tp1Hit) { const tr = hiN + P.trailBuf; if (lt(tr, sl) && gt(tr, close)) sl = tr; }
        if (P.useAdd && !added && !tp1Hit && lt(close, microLo) && lt(close, eP) && lt(close, open) && volOK) {
          const newSL = roundUp(microLo + P.slBuffer, P.slRound);
          if (gt(newSL, close)) { added = true; sl = min(sl, newSL); sig = -2; evPrice = sl; }
        }
      }
    }

    const canTrade = pos === 0 && ev === 0 && (!P.useWindow || inWindow) && tradesToday < P.maxTrades && !(P.stopAfterWin && wonToday);
    const goShort = canTrade && !na(shortLvl) && na(longLvl) && volOK && bearOK;
    const goLong = canTrade && !na(longLvl) && na(shortLvl) && volOK && bullOK;

    let entryLvl = NaN, entryScore = 0;
    if (goShort || goLong) {
      const d = goShort ? -1 : 1;
      const stopP = d === -1 ? roundUp(shortExt + P.slBuffer, P.slRound) : roundDn(longExt - P.slBuffer, P.slRound);
      const r = d === -1 ? stopP - close : close - stopP;
      if (le(r, 0) || (P.maxStop > 0 && gt(r, P.maxStop))) {
        // skipped (stop too wide)
      } else {
        let t1 = NaN, t2 = NaN;
        const nT = lvP.length;
        for (let i = 0; i < nT; i++) {
          const p = lvP[i];
          const dist = d === -1 ? close - p : p - close;
          if (ge(dist, P.tp1MinR * r)) {
            if (na(t1) || lt(dist, d === -1 ? close - t1 : t1 - close)) t1 = p;
          }
        }
        if (na(t1)) t1 = close + d * P.fbTP1R * r;
        for (let i = 0; i < nT; i++) {
          const p = lvP[i];
          const dist = d === -1 ? close - p : p - close;
          const beyond1 = d === -1 ? lt(p, t1 - P.mergePts) : gt(p, t1 + P.mergePts);
          if (ge(dist, P.tp2MinR * r) && beyond1) {
            if (na(t2) || lt(dist, d === -1 ? close - t2 : t2 - close)) t2 = p;
          }
        }
        if (na(t2)) {
          const fb = close + d * P.fbTP2R * r;
          t2 = d === -1 ? min(fb, t1 - r) : max(fb, t1 + r);
        }
        pos = d; eP = close; sl = stopP; tp1 = t1; tp2 = t2; risk0 = r;
        added = false; tp1Hit = false; beDone = false;
        tradesToday += 1;
        sig = d;
        entryLvl = d === -1 ? shortLvl : longLvl;
        entryScore = d === -1 ? shortScore : longScore;
      }
    }

    // ---- outputs ----
    const isEntry = sig === 1 || sig === -1;
    const isAdd = sig === 2 || sig === -2;
    const isSig = isEntry || isAdd;
    if (isEntry) {
      nq0 = Math.floor(P.riskUSD / (risk0 * P.pvBig));
      mnq0 = Math.floor(P.riskUSD / (risk0 * P.pvMicro));
    }
    const sigPrice = isEntry ? eP : close;
    const sigRisk = isEntry ? risk0 : Math.abs(close - sl);
    put("TVX_SIGNAL", bi, sig);
    put("ENTRY", bi, isSig ? sigPrice : NaN);
    put("SL", bi, isSig ? sl : NaN);
    put("TP1", bi, isSig ? tp1 : NaN);
    put("TP2", bi, isSig ? tp2 : NaN);
    put("RISK_PTS", bi, isSig ? sigRisk : NaN);
    put("NQ", bi, isSig ? nq0 : NaN);
    put("MNQ", bi, isSig ? mnq0 : NaN);
    put("RR1", bi, isSig && gt(sigRisk, 0) ? Math.abs(tp1 - sigPrice) / sigRisk : NaN);
    put("RR2", bi, isSig && gt(sigRisk, 0) ? Math.abs(tp2 - sigPrice) / sigRisk : NaN);
    put("LEVEL", bi, isEntry ? entryLvl : isAdd ? (sig === 2 ? microHi : microLo) : NaN);
    put("SCORE", bi, isEntry ? entryScore : NaN);
    put("EV_PRICE", bi, ev !== 0 ? (ev >= 5 ? evPrice : sl) : NaN);
    put("ROUGE", bi, isSig ? sl : NaN);
    put("IBLV_EVENT", bi, ev !== 0 ? ev : NaN);
    put("ONH", bi, P.useON ? onH : NaN);
    put("ONL", bi, P.useON ? onL : NaN);
    put("PMH", bi, P.usePM ? pmH : NaN);
    put("PML", bi, P.usePM ? pmL : NaN);
    put("PDH", bi, P.usePD ? pdH : NaN);
    put("PDL", bi, P.usePD ? pdL : NaN);
    // chart only: open trade lines (Pine draws these with line.new); not used by alerts
    put("POS_ENTRY", bi, pos !== 0 ? eP : NaN);
    put("POS_SL", bi, pos !== 0 ? sl : NaN);
    put("POS_TP1", bi, pos !== 0 ? tp1 : NaN);
    put("POS_TP2", bi, pos !== 0 ? tp2 : NaN);
  }
  return { plots, ms: Date.now() - t0, engine: "native-iblv" };
}

// Lines the chart should draw for IBLV (session levels + the open trade), with fixed colours.
const LINE_STYLE = { ONH: "#ff9800", ONL: "#ff9800", PMH: "#00bcd4", PML: "#00bcd4", PDH: "#9e9e9e", PDL: "#9e9e9e", POS_ENTRY: "#e0e0e0", POS_SL: "#f92855", POS_TP1: "#8bd9a8", POS_TP2: "#2dc08e" };
export function iblvLines(plots) {
  const out = [];
  for (const [name, color] of Object.entries(LINE_STYLE)) {
    const d = (plots[name] || []).filter(x => typeof x.value === "number");
    if (d.length) out.push({ name, color, data: d });
  }
  return out;
}
export const IBLV_EVENT_TEXT = { 3: "TP1", 4: "BE", 5: "TP2 ✓", 6: "SL ✗", 7: "BE/trail", 8: "Time exit" };
