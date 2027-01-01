'use strict';
// 10 条赛道，用径向谐波曲线生成，保证闭合且无自交、弯道丰富
const TRACK_DEFS = [
  { name: "阿尔伯特公园赛道", country: "澳大利亚", width: 26, baseR: 520, ax: 1.05, ay: 0.82, h: [[2,.15,.4],[5,.09,1.1],[11,.045,.2]] },
  { name: "巴林国际赛道",     country: "巴林",     width: 27, baseR: 540, ax: 1.12, ay: 0.78, h: [[1,.10,0],[4,.13,.8],[7,.07,2.0],[15,.045,0]] },
  { name: "蒙特卡洛街道",     country: "摩纳哥",   width: 17, baseR: 380, ax: 1.00, ay: 1.00, h: [[3,.20,.5],[6,.11,1.5],[13,.06,0]] },
  { name: "吉尔·维伦堡赛道",  country: "加拿大",   width: 20, baseR: 470, ax: 1.18, ay: 0.80, h: [[2,.17,.9],[4,.10,2.2],[8,.075,.5],[17,.04,1.0]] },
  { name: "红牛环",           country: "奥地利",   width: 20, baseR: 340, ax: 1.30, ay: 1.00, h: [[2,.16,.2],[7,.13,1.9],[5,.05,.8]] },
  { name: "银石赛道",         country: "英国",     width: 28, baseR: 560, ax: 1.00, ay: 1.00, h: [[3,.12,.7],[6,.08,2.4],[12,.05,1.1],[19,.03,.4]] },
  { name: "斯帕-弗朗科尔尚",  country: "比利时",   width: 28, baseR: 600, ax: 1.15, ay: 0.90, h: [[2,.16,1.3],[5,.10,.3],[9,.07,2.6]] },
  { name: "铃鹿赛道",         country: "日本",     width: 24, baseR: 500, ax: 1.20, ay: 0.85, h: [[3,.14,.9],[4,.12,2.1],[10,.06,.7],[6,.05,3.5]] },
  { name: "美洲赛道",         country: "美国",     width: 24, baseR: 460, ax: 0.95, ay: 1.10, h: [[2,.19,.6],[5,.11,1.7],[8,.085,.2],[14,.05,2.9]] },
  { name: "亚斯码头赛道",     country: "阿联酋",   width: 26, baseR: 520, ax: 1.10, ay: 0.88, h: [[1,.12,.3],[4,.15,1.2],[7,.09,2.7],[11,.055,.9]] },
];

function buildTrack(def) {
  // 1. 原始采样
  const N = 1600;
  const raw = [];
  for (let i = 0; i < N; i++) {
    const th = (i / N) * Math.PI * 2;
    let r = 1;
    for (const [k, a, p] of def.h) r += a * Math.sin(k * th + p);
    r *= def.baseR;
    raw.push({ x: Math.cos(th) * r * def.ax, y: Math.sin(th) * r * def.ay });
  }
  // 2. 按弧长重采样为 M 个等距点
  let total = 0;
  for (let i = 0; i < N; i++) {
    const a = raw[i], b = raw[(i + 1) % N];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const M = 640;
  const spacing = total / M;
  const rp = resample(raw, M);

  // 3. 切线 / 法线 / 内方向 / 曲率
  const c = [], nx = [], ny = [], ang = [], inward = [];
  for (let i = 0; i < M; i++) {
    const p = rp[i], pa = rp[(i - 1 + M) % M], pb = rp[(i + 1) % M];
    let tx = pb.x - pa.x, ty = pb.y - pa.y;
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    c.push(p); ang.push(Math.atan2(ty, tx));
    const _nx = -ty, _ny = tx;
    // 指向赛道内侧（原点方向）
    const dot = _nx * (-p.x) + _ny * (-p.y);
    const s = dot >= 0 ? 1 : -1;
    nx.push(_nx * s); ny.push(_ny * s); inward.push(s);
  }
  // 曲率（相邻切线夹角 / 弧长，带符号），再平滑取窗口内最强弯
  const rawK = new Array(M);
  for (let i = 0; i < M; i++) {
    let da = ang[(i + 1) % M] - ang[i];
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    rawK[i] = da / spacing;
  }
  const curv = new Array(M), curvS = new Array(M);
  const W = 7;
  for (let i = 0; i < M; i++) {
    let best = 0;
    for (let k = -W; k <= W; k++) {
      const v = rawK[(i + k + M) % M];
      if (Math.abs(v) > Math.abs(best)) best = v;
    }
    curvS[i] = best * 0.9 + rawK[i] * 0.1;
    curv[i] = Math.max(0.0008, Math.abs(curvS[i]));
  }
  // 超车模式区域：直道段（|曲率| 小且连续长度 >= 14 个采样点），供检测/激活使用
  const overtakeZones = [];
  const otZoneOf = new Array(M).fill(-1);
  {
    const TH = 0.007, MIN_LEN = 14;
    let base = 0;
    for (let i = 0; i < M; i++) if (Math.abs(curvS[i]) >= TH) { base = i; break; }
    let zs = -1, zlen = 0;
    for (let k = 1; k <= M; k++) {
      const i = (base + k) % M;
      const straight = k < M && Math.abs(curvS[i]) < TH;
      if (straight) {
        if (zs < 0) zs = i;
        zlen++;
      } else if (zs >= 0) {
        if (zlen >= MIN_LEN) {
          const id = overtakeZones.length;
          overtakeZones.push({ start: zs, len: zlen });
          for (let q = 0; q < zlen; q++) otZoneOf[(zs + q) % M] = id;
        }
        zs = -1; zlen = 0;
      }
    }
  }

  // 4. 累计里程
  const cum = new Array(M);
  cum[0] = 0;
  for (let i = 1; i < M; i++) cum[i] = cum[i - 1] + spacing;
  const length = cum[M - 1] + Math.hypot(c[0].x - c[M - 1].x, c[0].y - c[M - 1].y);

  // 5. 维修区：起点线前 10% 附近布置入口/通道/出口，沿内侧平行通道行驶
  const hw = def.width / 2;
  const laneOff = hw + 13;
  const pitIdx = Math.round(M * 0.90);
  const pitEnterIdx = (pitIdx + M - 14) % M;
  const pitExitIdx = (pitIdx + 8) % M;
  const pitLane = [];
  for (let i = pitEnterIdx; i <= pitExitIdx; i++) {
    pitLane.push({ x: c[i].x + nx[i] * laneOff, y: c[i].y + ny[i] * laneOff });
  }
  const boxPos = pitIdx - pitEnterIdx;
  const pitBox = { x: pitLane[boxPos].x, y: pitLane[boxPos].y, idx: pitIdx };
  const pitRejoin = {
    x: c[pitExitIdx].x + nx[pitExitIdx] * hw * 0.4,
    y: c[pitExitIdx].y + ny[pitExitIdx] * hw * 0.4,
  };

  // 6. 边界
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  for (const p of c) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }

  const laps = Math.max(5, Math.min(14, Math.round(24000 / length)));

  return {
    name: def.name, country: def.country, width: def.width,
    pts: c, nx, ny, ang, curv, curvS, cum, spacing, M, length, laps,
    pitIdx, pitBox, pitEnterIdx, pitExitIdx, pitLane, pitRejoin, laneOff,
    overtakeZones, otZoneOf,
    bounds: { minX, minY, maxX, maxY }
  };
}

function resample(raw, M) {
  const N = raw.length;
  const seg = new Array(N);
  let total = 0;
  for (let i = 0; i < N; i++) {
    const a = raw[i], b = raw[(i + 1) % N];
    seg[i] = Math.hypot(b.x - a.x, b.y - a.y);
    total += seg[i];
  }
  const step = total / M;
  const out = [];
  let i = 0, acc = 0, t = 0;
  for (let j = 0; j < M; j++) {
    const target = j * step;
    while (acc + seg[i] < target && i < N - 1) { acc += seg[i]; i++; }
    const f = seg[i] > 0 ? (target - acc) / seg[i] : 0;
    const a = raw[i], b = raw[(i + 1) % N];
    out.push({ x: a.x + (b.x - a.x) * Math.min(1, f), y: a.y + (b.y - a.y) * Math.min(1, f) });
    t = f;
  }
  return out;
}

const TRACKS = TRACK_DEFS.map(buildTrack);
