'use strict';
/* ================= 配置 ================= */
const CFG = {
  dt: 1 / 60,
  CAR_R: 2.8,
  BASE_MAX: 58,      // 满性能极速 (单位/秒)
  ACCEL: 27,
  BRAKE: 46,
  DRAG: 3.5,
  TURN: 2.05,
  LAT: 42,           // 横向抓地 G(单位)
  PIT_TIME: 3,
  PIT_SPEED: 28,     // 维修区通道限速
  PIT_BOOST: 12,     // 进站后提速 buff 秒数
  OVERTAKE_MULT: 1.06,   // 超车模式极速倍率
  OVERTAKE_ACCEL: 1.25,  // 超车模式加速倍率
  OVERTAKE_GAP: 1.0,     // 与前车差距 ≤ 1.0s 才能开启超车模式
  SC_TIME: 8,
  VSC_TIME: 3,
  RED_TIME: 6,
  POINTS: [25, 18, 15, 13, 10, 8, 6, 4, 2, 1],
  SAVE_KEY: 'f1-season-save-v3',
};

const keys = {};
window.addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Shift'].includes(e.key)) { keys[e.key] = true; e.preventDefault(); }
});
window.addEventListener('keyup', e => { keys[e.key] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

function disposeObject(obj) {
  if (!obj) return;
  obj.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (Array.isArray(o.material)) o.material.forEach(m => m.dispose());
      else o.material.dispose();
    }
  });
}

/* ================= 车手名单 ================= */
// d: [车手名, 实力]，玩家在绯红车队 2 号车，正常实力基准为 1.0
const TEAMS = [
  { n: '绯红车队', c: '#e10600', d: [['维斯康', 2.0], ['你', 1.0]] },
  { n: '银隼车队', c: '#c8d3dd', d: [['阿玛尔', 1.3], ['勒格罗', 0.945]] },
  { n: '深蓝车队', c: '#2560c8', d: [['岩本', 0.98], ['杜邦', 0.93]] },
  { n: '柠檬车队', c: '#e8c816', d: [['埃里克松', 0.955], ['莫雷诺', 0.915]] },
  { n: '翡翠车队', c: '#27a56a', d: [['川岛', 0.94], ['鲍威尔', 0.90]] },
  { n: '紫罗兰车队', c: '#8b5cf6', d: [['施泰因', 0.925], ['奥利维拉', 0.885]] },
  { n: '橙风车队', c: '#f2791e', d: [['田中', 0.91], ['费尔南', 0.875]] },
  // 青蓝 / 玫瑰 / 铁灰：各去掉原第二车手（罗西 / 范德伯格 / 阿卜杜拉），
  // 接收来自暗金车队的三名强力车手
  { n: '青蓝车队', c: '#22b8cf', d: [['诺瓦克', 1.3], ['伯格', 0.90]] },
  { n: '玫瑰车队', c: '#ec4d8f', d: [['金田', 1.3], ['小林', 0.885]] },
  { n: '铁灰车队', c: '#7a8288', d: [['奥孔乔', 1.01], ['谭恩', 0.87]] },
  // 暗金车队保留两名最强车手（22 位车手：11 支车队 × 2）
  { n: '暗金车队', c: '#b8860b', d: [['霍尔', 2.0], ['马西莫', 1.8]] },
];

/* ================= 工具 ================= */
function nearestIdx(t, x, y, hint) {
  const M = t.M;
  let best = 0, bd = 1e18;
  if (hint == null) {
    for (let i = 0; i < M; i++) {
      const p = t.pts[i]; const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
  } else {
    for (let k = -28; k <= 28; k++) {
      const i = (hint + k + M) % M;
      const p = t.pts[i]; const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
  }
  return best;
}

/* ================= 主类 ================= */
class Game {
  constructor() {
    this.canvas = document.getElementById('cv');
    this.hudCtx = this.canvas.getContext('2d');
    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    this.resize();
    this.state = 'menu';
    this.cars = [];
    this.track = null;
    this.msgs = [];
    this.season = null;
    this.accumulator = 0;
    this.initThree();
  }

  resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    if (this.renderer) {
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
    }
  }

  /* ---------- 赛季流程 ---------- */
  startSeason(cont) {
    let s = null;
    if (cont) { try { s = JSON.parse(localStorage.getItem(CFG.SAVE_KEY)); } catch (e) { } }
    if (!s || typeof s.raceIdx !== 'number') s = null;
    if (!s) s = { raceIdx: 0, pts: {}, laps: {} };
    this.season = s;
    this.buildRoster();
    this.openWeekend();
  }

  buildRoster() {
    // 清理上一赛季残留的车辆模型，避免出现幽灵车
    if (this.scene) {
      for (const c of this.cars) {
        if (c.mesh) { this.scene.remove(c.mesh); disposeObject(c.mesh); }
      }
    }
    this.cars = [];
    let aiIdx = 0;
    for (const tm of TEAMS) {
      tm.d.forEach(([name, sk], di) => {
        const isPlayer = (tm.n === '绯红车队' && di === 1);
        const car = {
          id: isPlayer ? 'player' : 'ai' + (aiIdx++),
          name: isPlayer ? '你' : name,
          team: tm.n, color: tm.c, skill: isPlayer ? 1.0 : sk,
          isPlayer,
          x: 0, y: 0, hd: 0, speed: 0, cond: 100, boostT: 0,
          aiLean: 0, steerVis: 0, mesh: null,
          state: 'race', pitT: 0, pitCool: 0, hitCd: 0, wallCd: 0, wallHot: false, aiOffset: 0,
          idx: 0, prevIdx: 0, off: 0, lap: 1, s: 0,
          lapStartT: 0, bestLap: 0,
          pos: 1, gapAhead: 0, gapBehind: 0,
          finished: false, finishOrder: -1,
        };
        this.cars.push(car);
      });
    }
    this.player = this.cars.find(c => c.isPlayer);
    // 记录名字给积分榜
    for (const c of this.cars) if (!(c.id in this.season.pts)) { this.season.pts[c.id] = 0; this.season.names = this.season.names || {}; this.season.names[c.id] = c.name; }
    this.buildCarMeshes();
  }

  openWeekend() {
    const t = TRACKS[this.season.raceIdx];
    this.track = t;
    this.state = 'weekend';
    showScreen('scr-weekend');
    document.getElementById('wk-round').textContent = `第 ${this.season.raceIdx + 1} / 10 站 · ${t.country}`;
    document.getElementById('wk-name').textContent = t.name;
    document.getElementById('wk-info').innerHTML =
      `赛道长度: ${Math.round(t.length * 1.6)} m &nbsp;|&nbsp; 正赛圈数: ${t.laps} 圈<br>弯道数量: ${this.countCorners(t)} 处 &nbsp;|&nbsp; 路面宽度: ${t.width} m`;
    this.renderPreview(t);
    this.renderStandings();
    this.buildScene3D(t);
  }

  countCorners(t) {
    const M = t.M, TH = 0.008;
    let start = -1;
    for (let i = 0; i < M; i++) if (t.curv[i] <= TH) { start = i; break; }
    if (start < 0) return 1; // 全圈都是弯道
    let n = 0, busy = false;
    for (let k = 1; k <= M; k++) {
      const i = (start + k) % M;
      if (t.curv[i] > TH) { if (!busy) { n++; busy = true; } } else busy = false;
    }
    return n;
  }

  renderStandings() {
    const rows = this.cars.slice().sort((a, b) => (this.season.pts[b.id] - this.season.pts[a.id]));
    document.getElementById('wk-standings').innerHTML = rows
      .map((c, i) => `<div class="row"><span>${i + 1}. ${c.name} <small style="color:${c.color}">${c.team}</small></span><span>${this.season.pts[c.id]} 分</span></div>`)
      .join('');
  }

  renderPreview(t) {
    const cv = document.getElementById('wk-preview');
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    const b = t.bounds, pad = 30;
    const sc = Math.min((cv.width - pad * 2) / (b.maxX - b.minX), (cv.height - pad * 2) / (b.maxY - b.minY));
    const ox = (cv.width - (b.maxX - b.minX) * sc) / 2 - b.minX * sc;
    const oy = (cv.height - (b.maxY - b.minY) * sc) / 2 - b.minY * sc;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#2c333f'; ctx.lineWidth = Math.max(3, t.width * sc);
    this.tracePath(ctx, t, (p) => [p.x * sc + ox, p.y * sc + oy]);
    ctx.stroke();
    ctx.strokeStyle = '#e10600'; ctx.lineWidth = 2;
    this.tracePath(ctx, t, (p) => [p.x * sc + ox, p.y * sc + oy]);
    ctx.stroke();
    const s = t.pts[0];
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(s.x * sc + ox, s.y * sc + oy, 4, 0, 7); ctx.fill();
  }

  tracePath(ctx, t, fn) {
    ctx.beginPath();
    for (let i = 0; i <= t.M; i++) {
      const [x, y] = fn(t.pts[i % t.M]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  /* ---------- 正赛 ---------- */
  startRace() {
    showScreen(null);
    this.msgs = [];
    const t = this.track;
    for (const c of this.cars) this.resetCar(c);
    // 取消排位赛：直接正赛，随机发车顺序（Fisher-Yates 洗牌）
    const ids = this.cars.map(c => c.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    this.grid = ids;
    this.grid.forEach((id, i) => this.placeOnGrid(this.cars.find(c => c.id === id), i));
    this.session = 'race';
    this.state = 'race_running';
    this.phase = 'lights';
    this.phaseT = 3.5;
    this.clock = 0;
    this.totalLaps = t.laps;
    this.flag = 'GREEN'; this.flagT = 0;
    this.incidents = [];
    this.retireTimes = [];
    this.mechFail = 0;
    this.finishOrder = [];
    this.endTimer = -1;
    this.msg('正赛：随机发车！五红灯熄灭即起步！', '#ffd23f', 3);
  }

  resetCar(c) {
    c.cond = 100; c.boostT = 0; c.state = 'race'; c.pitT = 0; c.pitCool = 0;
    c.speed = 0; c.lap = 0; c.lapStartT = 0; c.bestLap = 0;
    c.finished = false; c.finishOrder = -1; c.hitCd = 0; c.wallCd = 0; c.wallHot = false; c.aiOffset = 0;
    c.pitPhase = null; c.pitSeg = 0; c.pitIn = null; c.pitOut = null;
    c.overtakeOn = false; c.otAllowed = false; c.otZone = -1;
    c.s = 0; c.pos = 1; c.gapAhead = 0; c.gapBehind = 0; c.steerVis = 0; c.aiLean = 0;
  }

  placeOnGrid(c, row) {
    const t = this.track;
    const idx = (t.M - 12 - row * 7 + t.M * 2) % t.M; // 发车格在起点线之前(逆着行进方向)
    const side = (row % 2 === 0 ? -1 : 1) * 5;
    c.x = t.pts[idx].x + t.nx[idx] * side;
    c.y = t.pts[idx].y + t.ny[idx] * side;
    c.hd = t.ang[idx];
    c.idx = idx; c.prevIdx = idx; c.off = side;
    c.speed = 0; c.aiOffset = 0;
  }

  /* ---------- 物理主循环 ---------- */
  step(dt) {
    const t = this.track;
    if (this.phase === 'lights') {
      this.phaseT -= dt;
      if (this.phaseT <= 0) {
        this.phase = 'go';
        this.goTime = this.clock;
        this.msg('五灯灭 —— 出发！！', '#4ade80', 1.5);
      }
      return;
    }
    this.clock += dt;

    // 旗语状态机
    this.updateFlags(dt);

    const frozen = this.flag === 'RED';

    for (const c of this.cars) {
      c.hitCd = Math.max(0, c.hitCd - dt); c.wallCd = Math.max(0, c.wallCd - dt);
      if (c.state === 'pit') {
        this.updatePit(c, dt);
        continue;
      }
      if (c.state === 'retired' || frozen || c.finished) {
        if (c.state === 'retired') {
          c.speed = 0;
        } else {
          c.speed = Math.max(0, c.speed - 30 * dt);
          this.moveCar(c, dt);
          this.trackConstraint(c, dt);
        }
        continue;
      }
      c.boostT = Math.max(0, c.boostT - dt);
      c.pitCool = Math.max(0, c.pitCool - dt);
      this.updateOvertake(c);
      if (c.isPlayer) this.playerInput(c, dt); else this.aiInput(c, dt);
      // 性能衰减（正常行驶磨损）
      const mS = this.maxSpeed(c);
      c.cond = Math.max(0, c.cond - dt * (0.045 + 0.085 * (c.speed / (mS || 1))));
      // AI 随机机械故障（绿旗时，全场最多 3 起），保证安全车/红旗真实出现
      if (!c.isPlayer && this.session === 'race' && this.phase === 'go' && this.flag === 'GREEN' &&
          this.mechFail < 3 && c.state === 'race' && c.speed > 25 && Math.random() < dt * 0.0004) {
        this.mechFail++;
        this.msg(`${c.name} 赛车突发机械故障！`, '#fb923c', 2.5);
        this.retire(c, false);
      }
      if (this.flag === 'SC') c.speed = Math.min(c.speed, mS * 0.55);
      if (this.flag === 'VSC') c.speed = Math.min(c.speed, mS * 0.72);
      this.moveCar(c, dt);
      this.trackConstraint(c, dt);
      // 玩家进站：进站不强制，需在入口缺口处手动打方向驶入维修区通道；直行即跳过
      if (c.isPlayer && this.session === 'race' && c.pitCool <= 0 && this.flag !== 'RED' &&
          this.inPitEntryZone(t, c.idx) && c.off > t.laneOff - 4.5) {
        this.enterPit(c);
      }
    }

    this.carCollisions(dt);
    this.updateProgress();
    this.checkRaceEnd(dt);
  }

  perf(c) { return (0.70 + 0.30 * (c.cond / 100)) * (c.boostT > 0 ? 1.05 : 1); }
  maxSpeed(c) {
    let m = CFG.BASE_MAX * this.perf(c);
    if (!c.isPlayer) m *= (0.93 + 0.07 * c.skill);
    if (c.overtakeOn) m *= CFG.OVERTAKE_MULT;
    return m;
  }

  // 超车模式（现代 F1 规则简化版）：
  // - 仅绿旗、非首圈、正赛中可用；
  // - 在直道超车区起点检测与前一名的差距，≤ 1.0 秒才获得本区使用许可；
  // - 玩家按住 空格/Shift 激活，刹车或离开超车区即关闭；AI 获得许可后自动使用。
  updateOvertake(c) {
    const t = this.track;
    const zone = (t.otZoneOf) ? t.otZoneOf[c.idx] : -1;
    const canUse = this.session === 'race' && this.flag === 'GREEN' &&
      c.state === 'race' && !c.finished && c.lap > 1 && zone >= 0;
    if (!canUse) {
      c.overtakeOn = false; c.otAllowed = false; c.otZone = -1;
      return;
    }
    if (c.otZone !== zone) {
      // 进入新的超车区：在起点检测与前车差距
      c.otZone = zone;
      const ahead = this.ranking ? this.ranking[c.pos - 2] : null;
      const gap = ahead ? (ahead.s - c.s) / 55 : Infinity;
      c.otAllowed = gap > 0 && gap <= CFG.OVERTAKE_GAP;
    }
    if (c.isPlayer) {
      c.overtakeOn = c.otAllowed && !!(keys[' '] || keys['Shift']) && !keys['ArrowDown'];
      if (keys['ArrowDown']) c.otAllowed = false; // 刹车关闭，本超车区剩余路段不可再用
    } else {
      c.overtakeOn = c.otAllowed;
    }
  }

  playerInput(c, dt) {
    const throttle = keys['ArrowUp'], brake = keys['ArrowDown'];
    let steer = 0;
    if (keys['ArrowLeft']) steer -= 1;
    if (keys['ArrowRight']) steer += 1;
    const mS = this.maxSpeed(c);
    const acc = CFG.ACCEL * (c.overtakeOn ? CFG.OVERTAKE_ACCEL : 1);
    // 被撞后可能短暂超过自身极速：此时不再强制钳制，仅自然减速
    if (throttle) {
      if (c.speed < mS) c.speed = Math.min(mS, c.speed + acc * dt);
      else c.speed = Math.max(mS, c.speed - CFG.DRAG * dt);
    } else if (brake) c.speed = Math.max(0, c.speed - CFG.BRAKE * dt);
    else c.speed = Math.max(0, c.speed - CFG.DRAG * dt);
    c.hd += steer * CFG.TURN * dt * clamp(c.speed / 16, 0, 1);
    c.steerVis += (steer - c.steerVis) * Math.min(1, dt * 8);
    c.aiLean = steer;
  }

  aiInput(c, dt) {
    const t = this.track, mS = this.maxSpeed(c);
    // 弯道限速：预视曲率
    const look = clamp(Math.round((28 + c.speed * 1.6) / t.spacing), 3, 70);
    let kmax = 0;
    for (let k = 1; k <= look; k++) kmax = Math.max(kmax, t.curv[(c.idx + k) % t.M]);
    // 弯道限速不能超过轮胎抓地极限：高实力车手通过更接近极限的走线获益，而不是无限提高过弯速度
    const vCorner = Math.sqrt(CFG.LAT / Math.max(kmax, 0.0008)) * Math.min(0.99, 0.82 + 0.14 * c.skill);
    let vT = Math.min(mS * (0.90 + 0.10 * c.skill), vCorner * Math.min(1.02, 0.9 + 0.12 * c.skill));
    // 前方车辆：保持安全车距 + 果断绕行
    for (const o of this.cars) {
      if (o === c || o.state === 'pit') continue;
      const dx = o.x - c.x, dy = o.y - c.y;
      const d = Math.hypot(dx, dy);
      if (d < 60 && d > 0.01) {
        const fx = Math.cos(c.hd), fy = Math.sin(c.hd);
        const along = dx * fx + dy * fy;
        const lat = -dx * fy + dy * fx;
        if (along > 0 && Math.abs(lat) < 16) {
          const blocked = o.state === 'retired' || o.speed < 8;
          // 安全速度：保证能在剩余距离内刹住，同时不慢于绕行动力
          const vSafe = blocked ? Math.max(12, along * 1.1) : Math.max(o.speed, (along - 12) * 1.6);
          vT = Math.min(vT, vSafe);
          // 横向绕开
          const dir = lat >= 0 ? -1 : 1;
          c.aiOffset = clamp(c.aiOffset + dir * dt * 26, -t.width / 2 + 4.5, t.width / 2 - 4.5);
        }
      }
    }
    if (Math.abs(c.aiOffset) > 0.5) c.aiOffset *= (1 - dt * 1.5);
    // 理想线：朝弯道内侧偏移，切弯心（幅度随赛道宽度收缩，避免贴墙）
    const latLim = Math.max(0, t.width / 2 - 6.5);
    const lineLim = Math.max(0, t.width / 2 - 9);
    const kS = t.curvS[(c.idx + 3) % t.M];
    const line = Math.sign(kS) * Math.min(lineLim, Math.abs(kS) * 600 * (0.6 + 0.4 * c.skill));
    // 跟随目标点：纯追踪控制（前视距离随车速变化，转向指令按所需横摆角速度换算）
    const laDist = 10 + c.speed * 0.55;
    const la = clamp(Math.round(laDist / t.spacing), 2, 30);
    const ti = (c.idx + la) % t.M;
    const aim = clamp(line + c.aiOffset, -latLim, latLim);
    const tx = t.pts[ti].x + t.nx[ti] * aim, ty = t.pts[ti].y + t.ny[ti] * aim;
    let want = Math.atan2(ty - c.y, tx - c.x) - c.hd;
    while (want > Math.PI) want -= Math.PI * 2;
    while (want < -Math.PI) want += Math.PI * 2;
    const yawMax = CFG.TURN * clamp(c.speed / 16, 0, 1);
    const steer = yawMax > 1e-4 ? clamp((2 * c.speed * Math.sin(want)) / (laDist * yawMax), -1, 1) : 0;
    const acc = CFG.ACCEL * (c.overtakeOn ? CFG.OVERTAKE_ACCEL : 1);
    if (c.speed < vT) c.speed = Math.min(vT, c.speed + acc * dt);
    else c.speed = Math.max(vT, c.speed - CFG.BRAKE * 0.7 * dt);
    c.hd += steer * CFG.TURN * dt * clamp(c.speed / 16, 0, 1);
    c.steerVis += (steer - c.steerVis) * Math.min(1, dt * 6);
    c.aiLean = steer;
    // AI 进站
    if (this.session === 'race' && c.cond < 46 && c.pitCool <= 0 && this.flag !== 'RED') {
      if (c.idx >= t.pitEnterIdx && c.idx <= t.pitIdx) this.enterPit(c);
    }
  }

  // 环形索引区间判断（含端点）
  inIdxRange(t, idx, a, b) {
    const M = t.M;
    const ai = ((a % M) + M) % M, bi = ((b % M) + M) % M;
    return ai <= bi ? (idx >= ai && idx <= bi) : (idx >= ai || idx <= bi);
  }

  // 维修区入口缺口 / 出口并线区（与护墙缺口、车辆可通过范围保持一致）
  inPitEntryZone(t, idx) { return this.inIdxRange(t, idx, t.pitEnterIdx - 2, t.pitEnterIdx + 8); }
  inPitExitZone(t, idx) { return this.inIdxRange(t, idx, t.pitIdx - 1, t.pitExitIdx + 6); }

  enterPit(c) {
    const t = this.track;
    const lane = t.pitLane;
    const boxPos = t.pitIdx - t.pitEnterIdx;
    const from = clamp(c.idx - t.pitEnterIdx, 0, boxPos - 1);
    // 入场路径：当前位置 → 通道入口 → 沿通道到维修位
    c.pitIn = [{ x: c.x, y: c.y }];
    for (let i = from; i <= boxPos; i++) c.pitIn.push(lane[i]);
    // 出场路径：维修位 → 沿通道到出口 → 并入赛道
    c.pitOut = [];
    for (let i = boxPos; i < lane.length; i++) c.pitOut.push(lane[i]);
    c.pitOut.push(t.pitRejoin);
    c.state = 'pit';
    c.pitPhase = 'in';
    c.pitSeg = 0;
    c.pitT = 0;
    c.speed = 0;
    c.overtakeOn = false; c.otAllowed = false; c.otZone = -1;
    if (c.isPlayer) this.msg('已手动驶入维修区通道…', '#ffd23f', 2);
  }

  // 沿折线路径匀速行驶，返回是否已到达终点
  followPath(c, pts, dt, speed) {
    let remaining = speed * dt;
    let guard = 0;
    while (remaining > 0 && c.pitSeg < pts.length - 1 && guard++ < 32) {
      const b = pts[c.pitSeg + 1];
      let dx = b.x - c.x, dy = b.y - c.y;
      const d = Math.hypot(dx, dy);
      if (d > 1e-6) c.hd = Math.atan2(dy, dx);
      if (d <= remaining) {
        c.x = b.x; c.y = b.y;
        remaining -= d;
        c.pitSeg++;
      } else {
        c.x += dx / d * remaining;
        c.y += dy / d * remaining;
        remaining = 0;
      }
    }
    c.speed = speed;
    return c.pitSeg >= pts.length - 1;
  }

  updatePit(c, dt) {
    if (c.pitPhase === 'in') {
      if (this.followPath(c, c.pitIn, dt, CFG.PIT_SPEED)) {
        c.pitPhase = 'stop';
        c.pitT = CFG.PIT_TIME;
        c.speed = 0;
        if (c.isPlayer) this.msg(`维修中 ${CFG.PIT_TIME} 秒`, '#2dd4bf', 2);
      }
    } else if (c.pitPhase === 'stop') {
      c.speed = 0;
      c.pitT -= dt;
      if (c.pitT <= 0) {
        c.pitPhase = 'out';
        c.pitSeg = 0;
        if (c.isPlayer) {
          const t = this.track;
          const lane = t.pitLane, boxPos = t.pitIdx - t.pitEnterIdx;
          const a = lane[Math.min(boxPos, lane.length - 2)], b = lane[Math.min(boxPos + 1, lane.length - 1)];
          c.x = t.pitBox.x; c.y = t.pitBox.y;
          c.hd = Math.atan2(b.y - a.y, b.x - a.x);
          c.idx = t.pitIdx; c.prevIdx = t.pitIdx; c.off = t.laneOff;
          c.speed = 0;
          this.msg('维修完成！请手动打方向驶回赛道', '#2dd4bf', 3);
        }
      }
    } else if (c.pitPhase === 'out') {
      if (c.isPlayer) this.updatePlayerPitExit(c, dt);
      else if (this.followPath(c, c.pitOut, dt, CFG.PIT_SPEED)) this.exitPit(c);
    }
  }

  // 玩家出站：手动驾驶（油门/刹车/方向）沿维修区通道驶出，到出口并线区后需手动打方向回赛道
  updatePlayerPitExit(c, dt) {
    const t = this.track, hw = t.width / 2;
    this.playerInput(c, dt);
    if (c.speed > CFG.PIT_SPEED) c.speed = CFG.PIT_SPEED;
    this.moveCar(c, dt);
    const idx = nearestIdx(t, c.x, c.y, c.idx);
    c.prevIdx = c.idx; c.idx = idx;
    const p = t.pts[idx];
    let off = (c.x - p.x) * t.nx[idx] + (c.y - p.y) * t.ny[idx];
    // 通道外侧边界
    const offMax = t.laneOff + 4.0;
    if (off > offMax) {
      c.x -= t.nx[idx] * (off - offMax); c.y -= t.ny[idx] * (off - offMax); off = offMax;
    }
    if (!this.inPitExitZone(t, idx)) {
      // 并线区之前：靠赛道一侧有维修区护墙
      const wallLim = hw + 3 + CFG.CAR_R;
      if (off < wallLim) {
        c.x += t.nx[idx] * (wallLim - off); c.y += t.ny[idx] * (wallLim - off); off = wallLim;
      }
    } else if (off <= hw - CFG.CAR_R) {
      // 手动打方向越过赛道内侧边缘，回到赛道
      c.off = off;
      this.finishPlayerPitExit(c);
      return;
    }
    c.off = off;
  }

  finishPlayerPitExit(c) {
    c.state = 'race';
    c.pitPhase = null; c.pitT = 0; c.pitSeg = 0;
    c.pitIn = null; c.pitOut = null;
    c.cond = Math.min(100, c.cond + 40);   // 进站后性能提升
    c.boostT = CFG.PIT_BOOST;
    c.pitCool = 25;
    c.wallHot = false; c.wallCd = 0.4; c.hitCd = 0.2;
    c.prevIdx = c.idx;
    this.msg('已驶回赛道！性能提升，新胎增益中', '#4ade80', 2.5);
  }

  exitPit(c) {
    const t = this.track;
    const idx = t.pitExitIdx;
    c.x = t.pitRejoin.x; c.y = t.pitRejoin.y;
    c.hd = t.ang[idx];
    c.idx = idx; c.prevIdx = idx;
    c.off = (c.x - t.pts[idx].x) * t.nx[idx] + (c.y - t.pts[idx].y) * t.ny[idx];
    c.state = 'race';
    c.pitPhase = null; c.pitT = 0; c.pitSeg = 0;
    c.pitIn = null; c.pitOut = null;
    c.cond = Math.min(100, c.cond + 40);   // 进站后性能提升
    c.boostT = CFG.PIT_BOOST;
    c.pitCool = 25;
    c.speed = 24;
    if (c.isPlayer) this.msg('维修完成！性能提升，新胎增益中', '#4ade80', 2.5);
  }

  moveCar(c, dt) {
    c.x += Math.cos(c.hd) * c.speed * dt;
    c.y += Math.sin(c.hd) * c.speed * dt;
  }

  trackConstraint(c, dt) {
    const t = this.track;
    const idx = nearestIdx(t, c.x, c.y, c.idx);
    c.prevIdx = c.idx; c.idx = idx;
    const p = t.pts[idx];
    const off = (c.x - p.x) * t.nx[idx] + (c.y - p.y) * t.ny[idx];
    c.off = off;
    const lim = t.width / 2 - CFG.CAR_R;
    if (Math.abs(off) > lim) {
      // 维修区入口缺口：允许玩家手动打方向穿过，不按撞墙处理
      if (c.isPlayer && this.session === 'race' && c.pitCool <= 0 && off > 0 && this.inPitEntryZone(t, idx)) {
        c.wallHot = false;
        return;
      }
      const excess = (Math.abs(off) - lim) * Math.sign(off);
      c.x -= t.nx[idx] * excess;
      c.y -= t.ny[idx] * excess;
      const rel = Math.abs(Math.sin(c.hd - t.ang[idx]));
      const normalV = c.speed * rel; // 撞墙法向速度：角度越正、速度越快越危险
      const fresh = !c.wallHot;      // 是否为一次新的接触
      let dmg;
      if (fresh && c.wallCd <= 0 && normalV > 5) {
        // 明显撞击：法向速度越高伤害越大，高速正面撞墙可直接报废
        dmg = normalV * 2.0 + c.speed * 0.15 + 2;
        c.wallCd = 0.45;
        if (c.isPlayer) this.msg(`护墙碰撞 -${dmg.toFixed(0)} 性能`, '#f87171', 1.2);
        c.speed *= clamp(1 - rel * 0.85, 0.2, 0.9);
      } else {
        // 贴墙刮擦持续损车；新的轻碰也有一次性损伤，反复蹭墙同样会报废
        dmg = dt * (4 + (20 + c.speed * 0.18) * rel);
        if (fresh) dmg += 2 + c.speed * 0.10 + normalV * 1.5;
        c.speed = Math.min(c.speed, this.maxSpeed(c) * (0.72 + 0.18 * (1 - rel)));
      }
      c.wallHot = true;
      this.damage(c, dmg);
      let da = t.ang[idx] - c.hd;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      c.hd += da * clamp(dmg * 0.05, 0.18, 0.9);
    } else if (Math.abs(off) < lim - 1.5) {
      c.wallHot = false;
    }
  }

  carCollisions(dt) {
    const R = CFG.CAR_R * 2 + 1;
    for (let i = 0; i < this.cars.length; i++) {
      for (let j = i + 1; j < this.cars.length; j++) {
        const a = this.cars[i], b = this.cars[j];
        if (a.state === 'pit' || b.state === 'pit') continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d >= R || d <= 0.001) continue;

        const ux = dx / d, uy = dy / d; // 由 a 指向 b 的碰撞法线
        const push = (R - d) / 2 + 0.05;
        const movable = c => c.state === 'race' && !c.finished;
        if (movable(a)) { a.x -= ux * push; a.y -= uy * push; }
        if (movable(b)) { b.x += ux * push; b.y += uy * push; }

        const fax = Math.cos(a.hd), fay = Math.sin(a.hd);
        const fbx = Math.cos(b.hd), fby = Math.sin(b.hd);
        const van = fax * ux + fay * uy; // a 方向在法线上的投影
        const vbn = fbx * ux + fby * uy; // b 方向在法线上的投影
        const relN = a.speed * van - b.speed * vbn; // 沿法线的接近速度
        if (relN <= 0) continue;

        const canDamage = a.hitCd <= 0 && b.hitCd <= 0;
        // 等质量冲量碰撞：正常有恢复系数；冷却期内按完全非弹性处理，可连续推车
        const e = canDamage ? 0.3 : 0;
        const imp = (1 + e) * relN / 2;
        // 沿法线交换动量：不限制被撞车极速，低速车会被明显撞快/推走
        a.speed = Math.max(0, a.speed - imp * van);
        b.speed = Math.max(0, b.speed + imp * vbn);

        if (canDamage) {
          // 偏心碰撞：两车各自朝远离对方的方向偏转，可把对手顶偏/顶转
          const yaw = Math.min(0.22, relN * 0.01);
          const crossA = fax * uy - fay * ux;
          const crossB = fbx * (-uy) - fby * (-ux);
          a.hd -= crossA * yaw;
          b.hd -= crossB * yaw;

          if (relN > 5) {
            // 碰撞伤害与实际撞击速度挂钩：高速追尾/对撞会造成严重车损乃至直接报废
            const dmgBase = (relN - 5) * 0.7 + 1 + Math.max(0, relN - 30) * 1.6;
            const dmgA = dmgBase * (0.8 + Math.random() * 0.1);
            const dmgB = dmgBase * (0.95 + Math.random() * 0.1);
            a.hitCd = b.hitCd = 0.5;
            if (a.isPlayer || b.isPlayer) {
              const other = a.isPlayer ? b : a;
              const dmgPl = a.isPlayer ? dmgA : dmgB;
              this.msg(`与 ${other.name} 碰撞 -${dmgPl.toFixed(0)} 性能`, '#f87171', 1.2);
            }
            this.damage(a, dmgA);
            this.damage(b, dmgB);
          } else if (relN > 2) {
            // 轻度接触只掉少量性能
            const dmg = (relN - 1) * 0.3;
            a.hitCd = b.hitCd = 0.25;
            this.damage(a, dmg);
            this.damage(b, dmg);
          }
        }
      }
    }
  }

  damage(c, dmg) {
    if (c.state !== 'race' || c.finished || dmg <= 0) return;
    c.cond -= dmg;
    if (c.cond <= 0) this.retire(c, dmg >= 55);
  }

  retire(c, bigHit) {
    c.cond = 0;
    c.state = 'retired';
    c.overtakeOn = false; c.otAllowed = false; c.otZone = -1;
    // 残骸滑向最近的护墙一侧，避免堵死赛道
    const t = this.track;
    const side = Math.abs(c.off) > 0.5 ? Math.sign(c.off) : (Math.random() > 0.5 ? 1 : -1);
    const lim = t.width / 2 - 3;
    const p = t.pts[c.idx];
    c.x = p.x + t.nx[c.idx] * side * lim;
    c.y = p.y + t.ny[c.idx] * side * lim;
    c.hd = t.ang[c.idx] + (Math.random() - 0.5) * 0.8;
    c.off = side * lim;
    if (this.session === 'race' && this.phase !== 'lights') {
      const onTrack = Math.abs(c.off) < t.width / 2 + 4;
      if (onTrack && c.lap <= this.totalLaps) {
        this.incidents.push({ x: c.x, y: c.y });
        this.retireTimes.push(this.clock);
        this.retireTimes = this.retireTimes.filter(tt => this.clock - tt < 12);
        this.msg(`${c.name} 赛车报废！${bigHit ? '剧烈撞击！' : ''}`, '#f87171', 2.5);
      }
    } else {
      this.msg(`${c.name} 报废`, '#f87171', 2);
    }
  }

  updateFlags(dt) {
    if (this.session !== 'race') return;
    this.flagT -= dt;
    switch (this.flag) {
      case 'GREEN':
        if (this.incidents.length > 0) {
          this.flag = 'SC'; this.flagT = CFG.SC_TIME;
          this.msg('⚠ 安全车出动，全场减速，禁止超车', '#facc15', 3);
        }
        break;
      case 'SC':
        if (this.incidents.length >= 2 || this.retireTimes.length >= 2) {
          this.flag = 'RED'; this.flagT = CFG.RED_TIME;
          this.msg('🚩 红旗！比赛暂停', '#f87171', 3);
        } else if (this.flagT <= 0) {
          this.flag = 'VSC'; this.flagT = CFG.VSC_TIME;
          this.msg('安全车即将回站…', '#e5e7eb', 2);
        }
        break;
      case 'RED':
        if (this.flagT <= 0) {
          this.flag = 'VSC'; this.flagT = CFG.VSC_TIME + 2;
          this.incidents = [];
          this.msg('比赛恢复，跟随前车', '#4ade80', 2.5);
        }
        break;
      case 'VSC':
        if (this.flagT <= 0) {
          this.flag = 'GREEN'; this.incidents = [];
          this.msg('🟢 绿旗！', '#4ade80', 1.5);
        }
        break;
    }
  }

  updateProgress() {
    const t = this.track;
    for (const c of this.cars) {
      if (c.state === 'pit') continue;
      // 过线检测（正向穿越起点线）
      if (c.prevIdx > t.M * 0.7 && c.idx < t.M * 0.3 && c.state === 'race' && !c.finished) {
        const lapT = this.clock - (c.lapStartT || this.goTime);
        if (lapT > 30) {
          if (c.bestLap === 0 || lapT < c.bestLap) c.bestLap = lapT;
        }
        c.lapStartT = this.clock;
        c.lap++;
        if (this.session === 'race' && c.lap > this.totalLaps) {
          c.finished = true;
          c.finishOrder = this.finishOrder.length;
          this.finishOrder.push(c.id);
          if (c.isPlayer) this.msg('🏁 你完成了比赛！', '#4ade80', 3);
        }
      } else if (c.prevIdx < t.M * 0.3 && c.idx > t.M * 0.7 && c.state === 'race' && !c.finished) {
        c.lap--;
      }
      c.s = (c.lap - 1) * t.length + t.cum[c.idx];
    }
    // 名次：完赛与仍在比赛的车辆按成绩排名；报废车辆单独归类在末尾，不参与名次和积分
    const running = [], dnf = [];
    for (const c of this.cars) {
      if (c.state === 'retired' && !c.finished) dnf.push(c);
      else running.push(c);
    }
    running.sort((a, b) => {
      if (a.finished && b.finished) return a.finishOrder - b.finishOrder;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.s - a.s;
    });
    dnf.sort((a, b) => b.s - a.s);
    running.forEach((c, i) => {
      c.pos = i + 1;
      const ahead = running[i - 1], behind = running[i + 1];
      c.gapAhead = ahead ? (ahead.s - c.s) / 55 : 0;
      c.gapBehind = behind ? (c.s - behind.s) / 55 : 0;
    });
    dnf.forEach((c, i) => {
      c.pos = running.length + i + 1;
      c.gapAhead = 0; c.gapBehind = 0;
    });
    this.ranking = running;
    this.dnfOrder = dnf;
  }

  checkRaceEnd(dt) {
    if (this.session !== 'race') return;
    const p = this.player;
    if (this.endTimer < 0) {
      // 以玩家完赛/退赛为结束条件，不再因 AI 先完赛而强制结束
      if (p.finished || p.state === 'retired') this.endTimer = 3;
    }
    if (this.endTimer >= 0) {
      this.endTimer -= dt;
      if (this.endTimer <= 0) this.endRace();
    }
  }

  endRace() {
    this.state = 'over';
    const classified = (this.ranking || []).filter(c => !(c.state === 'retired' && !c.finished));
    const dnf = (this.dnfOrder || []).filter(c => c.state === 'retired' && !c.finished);
    const order = classified.concat(dnf);
    const t = this.track;
    // AI 最快圈模拟（仅统计有成绩的车辆）
    let flCar = null, flTime = 1e9;
    for (const c of classified) {
      if (c.isPlayer) { if (c.bestLap > 0 && c.bestLap < flTime) { flTime = c.bestLap; flCar = c; } }
      else {
        const sim = c.bestLap > 0 ? c.bestLap : t.length / (CFG.BASE_MAX * c.skill * 0.82);
        if (sim < flTime && c.state !== 'retired') { flTime = sim; flCar = c; }
      }
    }
    const pts = [];
    classified.forEach((c, i) => {
      let p = CFG.POINTS[i] || 0;
      if (flCar === c && p > 0) p += 1;
      pts.push(p);
      this.season.pts[c.id] = (this.season.pts[c.id] || 0) + p;
    });
    // 报废车辆不得分
    for (const c of dnf) {
      pts.push(0);
      this.season.pts[c.id] = this.season.pts[c.id] || 0;
    }
    this.season.raceIdx++;
    const last = this.season.raceIdx >= TRACKS.length;
    localStorage.setItem(CFG.SAVE_KEY, JSON.stringify(this.season));

    if (last) {
      const rows = this.cars.slice().sort((a, b) => this.season.pts[b.id] - this.season.pts[a.id]);
      document.getElementById('ch-table').innerHTML = rows.map((c, i) =>
        `<div class="row${c.isPlayer ? ' me' : ''}"><span>${i + 1}. ${c.name} · ${c.team}</span><span>${this.season.pts[c.id]} 分</span></div>`).join('');
      showScreen('scr-champion');
      this.state = 'champion';
      localStorage.removeItem(CFG.SAVE_KEY);
      return;
    }
    document.getElementById('rr-title').textContent = `${t.name} · 正赛成绩`;
    const lead = classified[0] || order[0];
    const htmlClassified = classified.map((c, i) => {
      const gap = i === 0 ? '冠军' : '+' + Math.max(0, (lead.s - c.s) / 55).toFixed(1) + 's';
      return `<div class="row${c.isPlayer ? ' me' : ''}"><span>${i + 1}. ${c.name} · ${c.team}</span><span>${gap}${pts[i] ? ` &nbsp;+${pts[i]}分` : ''}</span></div>`;
    }).join('');
    const htmlDnf = dnf.map((c) => {
      const laps = Math.max(0, c.lap - 1);
      return `<div class="row dnf"><span>DNF ${c.name} · ${c.team}</span><span>报废（完成 ${laps} 圈）</span></div>`;
    }).join('');
    document.getElementById('rr-table').innerHTML = htmlClassified + htmlDnf;
    showScreen('scr-rresult');
  }

  /* ---------- 3D 渲染 ---------- */
  initThree() {
    if (typeof THREE === 'undefined') return;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.domElement.className = 'webgl';
    document.body.insertBefore(this.renderer.domElement, document.body.firstChild);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x8fc4e8);
    this.scene.fog = new THREE.Fog(0x8fc4e8, 500, 2200);
    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 4000);
    this.mirrorCam = new THREE.PerspectiveCamera(80, 3.2, 0.1, 4000);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445533, 0.95));
    const sun = new THREE.DirectionalLight(0xfff2dd, 0.95);
    sun.position.set(300, 500, 180);
    this.scene.add(sun);
    this.trackGrp = new THREE.Group();
    this.scene.add(this.trackGrp);
    this.camMode = 'chase';
    this.camPos = new THREE.Vector3(0, 40, -60);
    this.camLook = new THREE.Vector3(0, 0, 0);
    this.orbitA = 0;
  }

  buildScene3D(t) {
    if (!this.renderer) return;
    while (this.trackGrp.children.length) {
      const o = this.trackGrp.children.pop();
      disposeObject(o);
    }
    const M = t.M, hw = t.width / 2;
    const lam = (c) => new THREE.MeshLambertMaterial({ color: c });

    // 地面
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), lam(0x2e5c30));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.05;
    this.trackGrp.add(ground);

    // 缓冲区外侧砂石地
    this.trackGrp.add(this.ribbon(t, -(hw + 14), hw + 14, 0.0, 0xb9a06a));
    // 赛道
    this.trackGrp.add(this.ribbon(t, -hw, hw, 0.06, 0x33373d));
    // 边缘白线
    this.trackGrp.add(this.ribbon(t, hw - 0.6, hw, 0.09, 0xe8e8e8));
    this.trackGrp.add(this.ribbon(t, -hw, -hw + 0.6, 0.09, 0xe8e8e8));
    // 路肩(红白相间)
    this.trackGrp.add(this.ribbon(t, hw, hw + 1.8, 0.05, null, (i) => (Math.floor(i / 6) % 2 ? 0xe10600 : 0xffffff)));
    this.trackGrp.add(this.ribbon(t, -hw - 1.8, -hw, 0.05, null, (i) => (Math.floor(i / 6) % 2 ? 0xffffff : 0xe10600)));

    // 护栏墙（内侧维修区入口/出口留缺口，供赛车手动进出）
    const pitWallGaps = [
      [t.pitEnterIdx - 2, t.pitEnterIdx + 8],
      [t.pitIdx - 1, t.pitExitIdx + 6],
    ];
    this.trackGrp.add(this.wall(t, hw + 3, 1.3, pitWallGaps));
    this.trackGrp.add(this.wall(t, -(hw + 3), 1.3));

    // 起点线 + 龙门架
    const sBand = new THREE.Mesh(new THREE.PlaneGeometry(t.width, 2.4), lam(0xdddddd));
    sBand.rotation.x = -Math.PI / 2; sBand.rotation.z = -t.ang[0];
    sBand.position.set(t.pts[0].x, 0.1, t.pts[0].y);
    this.trackGrp.add(sBand);
    const gantry = new THREE.Group();
    const postM = lam(0x22252b), banM = lam(0xe10600);
    const p0 = t.pts[0], n0 = { x: t.nx[0], y: t.ny[0] };
    for (const s of [1, -1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.9, 9, 0.9), postM);
      post.position.set(p0.x + n0.x * s * (hw + 2), 4.5, p0.y + n0.y * s * (hw + 2));
      gantry.add(post);
    }
    const ban = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.8, (hw + 2) * 2), banM);
    ban.position.set(p0.x, 9.2, p0.y);
    ban.rotation.y = -t.ang[0] + Math.PI / 2;
    gantry.add(ban);
    this.trackGrp.add(gantry);

    // 看台(起点附近外侧)
    for (const s of [1, -1]) {
      const q = t.pts[Math.floor(M * 0.03)], qi = Math.floor(M * 0.03);
      const stand = new THREE.Mesh(new THREE.BoxGeometry(46, 10, 14), lam(s > 0 ? 0x8a93a3 : 0x6b7484));
      stand.position.set(q.x - t.nx[qi] * s * (hw + 26), 5, q.y - t.ny[qi] * s * (hw + 26));
      stand.rotation.y = -t.ang[qi];
      this.trackGrp.add(stand);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(48, 0.8, 16), lam(0xe10600));
      roof.position.set(stand.position.x, 10.6, stand.position.z);
      roof.rotation.y = stand.rotation.y;
      this.trackGrp.add(roof);
    }

    // 维修区通道（沿 pitLane 折线）+ 进出站连接坡道 + 车库 + 进站班组
    this.trackGrp.add(this.polyRibbon(t.pitLane, 9, 0.07, 0x5a616c));
    {
      const pe = t.pitEnterIdx, px = t.pitExitIdx;
      const inEdge = { x: t.pts[pe].x + t.nx[pe] * (hw - 0.5), y: t.pts[pe].y + t.ny[pe] * (hw - 0.5) };
      const outEdge = { x: t.pts[px].x + t.nx[px] * (hw - 0.5), y: t.pts[px].y + t.ny[px] * (hw - 0.5) };
      this.trackGrp.add(this.polyRibbon([inEdge, t.pitLane[0]], 8.5, 0.068, 0x5a616c));
      this.trackGrp.add(this.polyRibbon([t.pitLane[t.pitLane.length - 1], outEdge], 8.5, 0.068, 0x5a616c));
    }
    const gn = { x: t.nx[t.pitIdx], y: t.ny[t.pitIdx] };
    // 入口内侧虚线标记（提示玩家从虚线处驶入）
    const dashMat = lam(0xffffff);
    for (let i = t.pitEnterIdx - 6; i <= t.pitEnterIdx + 6; i++) {
      if ((i & 1) !== 0) continue;
      const j = (i + M) % M;
      const dash = new THREE.Mesh(new THREE.BoxGeometry(t.spacing * 1.5, 0.06, 0.55), dashMat);
      dash.position.set(t.pts[j].x + t.nx[j] * (hw - 1.3), 0.11, t.pts[j].y + t.ny[j] * (hw - 1.3));
      dash.rotation.y = -t.ang[j];
      this.trackGrp.add(dash);
    }
    // 维修位白线框
    const boxLine = new THREE.Mesh(new THREE.PlaneGeometry(7.5, 5.2), new THREE.MeshBasicMaterial({ color: 0xe8e8e8 }));
    boxLine.rotation.x = -Math.PI / 2;
    boxLine.rotation.z = -t.ang[t.pitIdx];
    boxLine.position.set(t.pitBox.x, 0.1, t.pitBox.y);
    this.trackGrp.add(boxLine);
    const garage = new THREE.Mesh(new THREE.BoxGeometry(26, 6, 10), lam(0x2b3140));
    garage.position.set(t.pitBox.x + gn.x * 10, 3, t.pitBox.y + gn.y * 10);
    garage.rotation.y = -t.ang[t.pitIdx];
    this.trackGrp.add(garage);
    const garageRoof = new THREE.Mesh(new THREE.BoxGeometry(27, 0.6, 11), lam(0xe10600));
    garageRoof.position.set(garage.position.x, 6.3, garage.position.z);
    garageRoof.rotation.y = garage.rotation.y;
    this.trackGrp.add(garageRoof);
    // 进站班组（6 人：前后千斤顶 + 四轮换胎枪），仅进站停车时出现
    const crew = new THREE.Group();
    const members = [];
    const crewCols = [0xe10600, 0xe10600, 0xf5f5f5, 0xf5f5f5, 0xe10600, 0xe10600];
    for (let k = 0; k < 6; k++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.3, 0.55), lam(crewCols[k]));
      body.position.y = 0.65;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), lam(0xf2c9a0));
      head.position.y = 1.55;
      g.add(body, head);
      crew.add(g);
      members.push(g);
    }
    crew.visible = false;
    this.trackGrp.add(crew);
    this.pitCrew = { group: crew, members };

    // 树木
    const treeN = 260;
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.5, 0.7, 4, 5), lam(0x5b4326), treeN);
    const crown = new THREE.InstancedMesh(new THREE.ConeGeometry(3.4, 8, 6), lam(0x1f6b2f), treeN);
    const mtx = new THREE.Matrix4();
    let ti = 0;
    for (let k = 0; k < treeN * 3 && ti < treeN; k++) {
      const i = Math.floor(Math.random() * M);
      const side = Math.random() > 0.5 ? 1 : -1;
      const d = hw + 22 + Math.random() * 90;
      const x = t.pts[i].x + t.nx[i] * side * d, y = t.pts[i].y + t.ny[i] * side * d;
      if (Math.hypot(x - t.pitBox.x, y - t.pitBox.y) < 60) continue;
      if (Math.hypot(x - t.pts[0].x, y - t.pts[0].y) < 70) continue;
      mtx.makeTranslation(x, 2, y); trunk.setMatrixAt(ti, mtx);
      mtx.makeTranslation(x, 8, y); crown.setMatrixAt(ti, mtx);
      ti++;
    }
    trunk.count = crown.count = ti;
    this.trackGrp.add(trunk, crown);
  }

  // 沿赛道的水平带状网格；o 为沿内向法线的偏移
  ribbon(t, o1, o2, y, color, colorFn) {
    const M = t.M, pos = [], idx = [], col = [];
    for (let i = 0; i <= M; i++) {
      const j = i % M, p = t.pts[j], nx = t.nx[j], ny = t.ny[j];
      pos.push(p.x + nx * o1, y, p.y + ny * o1);
      pos.push(p.x + nx * o2, y, p.y + ny * o2);
      if (colorFn) {
        const c = new THREE.Color(colorFn(i));
        col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      if (i < M) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (colorFn) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: colorFn ? 0xffffff : color, vertexColors: !!colorFn }));
  }

  // 沿任意折线生成的水平带状网格（用于维修区通道）
  polyRibbon(pts, width, y, color) {
    const pos = [], idx = [], hw = width / 2;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let tx = b.x - a.x, ty = b.y - a.y;
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const px = -ty * hw, py = tx * hw;
      pos.push(pts[i].x - px, y, pts[i].y - py, pts[i].x + px, y, pts[i].y + py);
      if (i < pts.length - 1) {
        const k = i * 2;
        idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }));
  }

  wall(t, off, h, gaps) {
    const M = t.M, pos = [], idx = [];
    const inGap = (i) => !!gaps && gaps.some(([a, b]) => this.inIdxRange(t, i, a, b));
    for (let i = 0; i < M; i++) {
      if (off > 0 && inGap(i)) continue; // 内侧护墙留出维修区缺口
      const j = i, k = (i + 1) % M;
      const p = t.pts[j], q = t.pts[k];
      const px = p.x + t.nx[j] * off, py = p.y + t.ny[j] * off;
      const qx = q.x + t.nx[k] * off, qy = q.y + t.ny[k] * off;
      const a = pos.length / 3;
      pos.push(px, 0, py, px, h, py, qx, 0, qy, qx, h, qy);
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0xb9bec7, side: THREE.DoubleSide }));
  }

  buildCarMeshes() {
    if (!this.renderer) return;
    for (const c of this.cars) {
      if (c.mesh) continue;
      const g = new THREE.Group();
      const team = new THREE.MeshLambertMaterial({ color: c.color });
      const dark = new THREE.MeshLambertMaterial({ color: 0x14161a });
      const grey = new THREE.MeshLambertMaterial({ color: 0x2a2e36 });
      const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
      // 单体壳 + 鼻锥
      add(new THREE.BoxGeometry(6.2, 1.0, 1.9), team, -0.4, 1.0, 0);
      add(new THREE.BoxGeometry(4.2, 0.65, 1.0), team, 4.6, 0.95, 0);
      // 前翼
      add(new THREE.BoxGeometry(2.2, 0.18, 5.2), dark, 6.6, 0.55, 0);
      add(new THREE.BoxGeometry(1.6, 0.7, 0.2), team, 6.6, 0.8, 2.5);
      add(new THREE.BoxGeometry(1.6, 0.7, 0.2), team, 6.6, 0.8, -2.5);
      // 侧箱
      add(new THREE.BoxGeometry(3.4, 1.3, 1.0), team, 0.8, 0.95, 1.5);
      add(new THREE.BoxGeometry(3.4, 1.3, 1.0), team, 0.8, 0.95, -1.5);
      // 引擎盖 + 进气箱
      add(new THREE.BoxGeometry(4.4, 1.2, 1.3), team, -3.2, 1.6, 0);
      add(new THREE.BoxGeometry(1.1, 1.1, 0.9), team, -1.2, 2.4, 0);
      // 尾翼
      add(new THREE.BoxGeometry(1.8, 0.18, 4.8), dark, -5.6, 3.1, 0);
      add(new THREE.BoxGeometry(1.9, 1.3, 0.18), team, -5.6, 2.4, 2.3);
      add(new THREE.BoxGeometry(1.9, 1.3, 0.18), team, -5.6, 2.4, -2.3);
      add(new THREE.BoxGeometry(0.25, 1.6, 0.25), grey, -5.4, 2.0, 0.9);
      add(new THREE.BoxGeometry(0.25, 1.6, 0.25), grey, -5.4, 2.0, -0.9);
      // Halo + 头盔
      const halo = add(new THREE.TorusGeometry(0.85, 0.11, 6, 14), grey, 1.4, 2.2, 0);
      halo.rotation.x = Math.PI / 2;
      add(new THREE.SphereGeometry(0.6, 10, 8), new THREE.MeshLambertMaterial({ color: 0xffd23f }), 1.4, 2.1, 0);
      // 车轮
      const wheels = [];
      const mkWheel = (x, z, r, w) => {
        const pivot = new THREE.Group();
        pivot.position.set(x, r, z);
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 14), new THREE.MeshLambertMaterial({ color: 0x0c0c0e }));
        tire.rotation.x = Math.PI / 2;
        pivot.add(tire);
        g.add(pivot);
        wheels.push(pivot);
      };
      mkWheel(4.4, 1.9, 0.95, 0.7); mkWheel(4.4, -1.9, 0.95, 0.7);
      mkWheel(-3.8, 2.1, 1.15, 0.95); mkWheel(-3.8, -2.1, 1.15, 0.95);
      // 底板阴影
      add(new THREE.BoxGeometry(11, 0.12, 2.4), dark, 0, 0.18, 0);
      g.userData.wheels = wheels;
      if (c.isPlayer) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(3.4, 3.9, 24), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.45, side: THREE.DoubleSide }));
        ring.rotation.x = -Math.PI / 2; ring.position.y = 0.12;
        g.add(ring);
      }
      this.scene.add(g);
      c.mesh = g;
    }
  }

  // 进站班组动画：停车期间从维修区冲出围车换胎
  updateCrew(dt) {
    const pc = this.pitCrew;
    if (!pc) return;
    const car = this.cars.find(c => c.state === 'pit' && c.isPlayer) ||
                this.cars.find(c => c.state === 'pit');
    if (!car || car.pitPhase !== 'stop') { pc.group.visible = false; return; }
    pc.group.visible = true;
    const t = this.track;
    const elapsed = CFG.PIT_TIME - car.pitT;
    const run = clamp(elapsed / 0.35, 0, 1);
    const ease = run * run * (3 - 2 * run);
    const fx = Math.cos(car.hd), fz = Math.sin(car.hd);
    const lx = -fz, lz = fx;
    const nx = t.nx[t.pitIdx], ny = t.ny[t.pitIdx];
    // 目标位置（相对赛车）：前/后千斤顶 + 四轮换胎
    const targets = [
      [6.0, 0], [-6.2, 0], [4.2, 2.8], [4.2, -2.8], [-3.8, 2.8], [-3.8, -2.8]
    ];
    for (let k = 0; k < pc.members.length; k++) {
      const m = pc.members[k];
      const f = targets[k][0], l = targets[k][1];
      const tx = car.x + fx * f + lx * l;
      const tz = car.y + fz * f + lz * l;
      // 待命位置：维修通道外侧、车库门前
      const hx = t.pitBox.x + nx * 6.0 + fx * (f * 0.85);
      const hz = t.pitBox.y + ny * 6.0 + fz * (f * 0.85);
      const x = hx + (tx - hx) * ease;
      const z = hz + (tz - hz) * ease;
      const bob = Math.abs(Math.sin(elapsed * 12 + k * 1.7)) * 0.16 * ease;
      m.position.set(x, bob, z);
      m.rotation.y = -Math.atan2(car.y - z, car.x - x);
      m.scale.y = 1 - 0.2 * ease * Math.abs(Math.sin(elapsed * 15 + k));
    }
  }

  update3D(dt) {
    if (!this.renderer || !this.track) return;
    const weekend = this.state === 'weekend';
    for (const c of this.cars) {
      if (!c.mesh) continue;
      const pitting = c.state === 'pit';
      c.mesh.visible = !weekend && !(this.camMode === 'cockpit' && c.isPlayer && !pitting);
      // 进站维修期间车身抬起并轻微抖动
      const lift = (pitting && c.pitPhase === 'stop') ? 0.2 + Math.sin((CFG.PIT_TIME - c.pitT) * 14) * 0.05 : 0;
      c.mesh.position.set(c.x, lift, c.y);
      c.mesh.rotation.set(0, -c.hd, c.state === 'retired' ? 0.1 : 0);
      let spin = c.speed * dt / 1.05;
      if (pitting && c.pitPhase === 'stop') spin = dt * 22; // 换胎/轮枪动画
      for (const w of c.mesh.userData.wheels) w.rotation.z -= spin;
    }
    if (weekend) {
      if (this.pitCrew) this.pitCrew.group.visible = false;
      this.orbitA += dt * 0.25;
      const t = this.track;
      const R = Math.max(t.bounds.maxX - t.bounds.minX, t.bounds.maxY - t.bounds.minY) * 0.62;
      this.camera.position.set(Math.cos(this.orbitA) * R, R * 0.72, Math.sin(this.orbitA) * R);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(0, 0, 0);
      this.camera.fov = 60; this.camera.updateProjectionMatrix();
      return;
    }
    this.updateCrew(dt);
    const p = this.player;
    const focus = (p.state === 'retired' && this.session === 'race' && this.ranking && this.ranking[0]) ? this.ranking[0] : p;
    const fx = Math.cos(focus.hd), fy = Math.sin(focus.hd);
    let px, py, pz, lx, ly, lz, fovT;
    const cockpit = this.camMode === 'cockpit' && p.state !== 'pit';
    if (cockpit) {
      px = focus.x + fx * 1.0; py = 2.75; pz = focus.y + fy * 1.0;
      lx = focus.x + fx * 90; ly = 2.3; lz = focus.y + fy * 90;
      fovT = 70 + focus.speed * 0.28;
    } else {
      const dist = 16 + focus.speed * 0.16, hgt = 5.6 + focus.speed * 0.03;
      px = focus.x - fx * dist; py = hgt; pz = focus.y - fy * dist;
      lx = focus.x + fx * 14; ly = 1.6; lz = focus.y + fy * 14;
      fovT = 68 + focus.speed * 0.4;
    }
    if (focus.speed > 40) { px += (Math.random() - 0.5) * 0.12; pz += (Math.random() - 0.5) * 0.12; }
    this.camPos.lerp(new THREE.Vector3(px, py, pz), 0.16);
    this.camLook.lerp(new THREE.Vector3(lx, ly, lz), 0.22);
    this.camera.position.copy(this.camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);
    const lean = focus.aiLean || 0;
    if (lean) this.camera.rotateZ(lean * 0.05);
    this.camera.fov += (clamp(fovT, 62, 100) - this.camera.fov) * 0.1;
    this.camera.updateProjectionMatrix();
  }

  renderMirrors() {
    if (!this.renderer || this.camMode !== 'cockpit' || this.state === 'weekend') return;
    const p = this.player;
    if (p.state === 'retired') return;
    const fx = Math.cos(p.hd), fy = Math.sin(p.hd);
    this.mirrorCam.position.set(p.x - fx * 4.2, 3.1, p.y - fy * 4.2);
    this.mirrorCam.up.set(0, 1, 0);
    this.mirrorCam.lookAt(p.x - fx * 60, 1.4, p.y - fy * 60);
    const W = window.innerWidth, H = window.innerHeight;
    const mw = Math.round(Math.min(300, W * 0.24)), mh = Math.round(mw / 3.2);
    const mx = Math.round((W - mw) / 2), my = Math.round(H * 0.055);
    this.renderer.setScissorTest(true);
    this.renderer.setViewport(mx, H - my - mh, mw, mh);
    this.renderer.setScissor(mx, H - my - mh, mw, mh);
    this.renderer.render(this.scene, this.mirrorCam);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, W, H);
  }

  render(dt) {
    const hud = this.hudCtx;
    const W = this.canvas.width, H = this.canvas.height;
    if (hud) hud.clearRect(0, 0, W, H);
    if (!this.track) return;
    if (hud && (this.state === 'race_running' || this.state === 'over')) {
      if (this.camMode === 'cockpit' && this.state !== 'over' && this.player.state !== 'pit') this.drawCockpitFrame(hud, W, H, this.player);
      this.drawHUD(hud, W, H);
      this.drawMinimap(hud, W, H, this.track);
    }
    if (!this.renderer) return;
    this.update3D(dt || 1 / 60);
    this.renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
    this.renderer.setScissorTest(false);
    this.renderer.render(this.scene, this.camera);
    this.renderMirrors();
  }

  drawCockpitFrame(ctx, W, H, p) {
    // 座舱边框
    ctx.fillStyle = 'rgba(8,10,14,0.92)';
    ctx.beginPath();
    ctx.moveTo(0, H); ctx.lineTo(0, H * 0.88);
    ctx.quadraticCurveTo(W / 2, H * 0.8, W, H * 0.88);
    ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(8,10,14,0.8)';
    ctx.fillRect(0, 0, W * 0.05, H); ctx.fillRect(W * 0.95, 0, W * 0.05, H);
    // 后视镜边框
    const mw = Math.min(300, W * 0.24), mh = mw / 3.2, mx = (W - mw) / 2, my = H * 0.055;
    ctx.strokeStyle = '#3a4150'; ctx.lineWidth = 5;
    ctx.strokeRect(mx - 2, my - 2, mw + 4, mh + 4);
    // 方向盘
    const cx = W / 2, cy = H * 0.94, r = H * 0.13;
    ctx.save();
    ctx.translate(cx, cy + r * 0.3);
    ctx.rotate((p.steerVis || 0) * 0.7);
    ctx.strokeStyle = '#181b21'; ctx.lineWidth = r * 0.34;
    ctx.beginPath(); ctx.arc(0, 0, r, Math.PI * 0.85, Math.PI * 2.15); ctx.stroke();
    ctx.fillStyle = '#22262e';
    ctx.fillRect(-r * 0.75, -r * 0.28, r * 1.5, r * 0.56);
    ctx.fillStyle = '#e10600';
    ctx.fillRect(-r * 0.62, -r * 0.2, r * 0.35, r * 0.16);
    ctx.fillStyle = '#ffd23f';
    ctx.fillRect(r * 0.27, -r * 0.2, r * 0.35, r * 0.16);
    ctx.restore();
  }

  drawHUD(ctx, W, H) {
    const t = this.track, p = this.player;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    // 左上：名次/圈数/速度
    ctx.fillStyle = 'rgba(10,12,18,.7)'; ctx.fillRect(14, 14, 250, 118);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 30px Consolas,monospace';
    ctx.fillText(`P${p.pos}`, 26, 24);
    ctx.font = '16px sans-serif'; ctx.fillStyle = '#9aa5b5';
    ctx.fillText(`/ ${this.ranking ? this.ranking.length : 20}`, 70, 40);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 20px Consolas,monospace';
    const lapNo = clamp(p.lap, 1, this.totalLaps);
    const lapTot = '/' + this.totalLaps;
    ctx.fillText(`LAP ${lapNo}${lapTot}`, 120, 26);
    ctx.fillStyle = '#ffd23f'; ctx.font = 'bold 26px Consolas,monospace';
    ctx.fillText(`${Math.round(p.speed * 5.2)} km/h`, 26, 62);
    // 性能条
    ctx.fillStyle = '#9aa5b5'; ctx.font = '13px sans-serif';
    ctx.fillText('性能', 26, 96);
    ctx.fillStyle = '#222a35'; ctx.fillRect(70, 98, 170, 14);
    const cc = p.cond > 55 ? '#4ade80' : p.cond > 25 ? '#facc15' : '#f87171';
    ctx.fillStyle = cc; ctx.fillRect(70, 98, 170 * clamp(p.cond / 100, 0, 1), 14);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 12px Consolas'; ctx.fillText(Math.round(p.cond) + '%', 245, 99);

    // 右上：与前车/后车差距
    ctx.fillStyle = 'rgba(10,12,18,.7)'; ctx.fillRect(W - 250, 14, 236, 84);
    ctx.textAlign = 'left'; ctx.font = '14px sans-serif';
    const rank = this.ranking || [];
    const ahead = rank[p.pos - 2], behind = rank[p.pos];
    ctx.fillStyle = '#e5e7eb';
    ctx.fillText(ahead ? `前车 ${ahead.name}  +${p.gapAhead.toFixed(2)}s` : '前车 — 你在领跑', W - 238, 26);
    ctx.fillStyle = '#9aa5b5';
    ctx.fillText(behind ? `后车 ${behind.name}  -${p.gapBehind.toFixed(2)}s` : '后车 — 尾车', W - 238, 48);
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText(p.bestLap ? `最快圈 ${p.bestLap.toFixed(2)}s` : `计时 ${this.clock.toFixed(1)}s`, W - 238, 70);

    // 顶部旗语
    const flagTxt = { GREEN: '🟢 绿旗', SC: '🚨 安全车', RED: '🚩 红旗', VSC: '🟡 虚线安全车' }[this.flag] || '';
    ctx.textAlign = 'center'; ctx.font = 'bold 20px sans-serif';
    ctx.fillStyle = this.flag === 'RED' ? '#f87171' : this.flag === 'SC' ? '#facc15' : '#4ade80';
    ctx.fillText(flagTxt + (this.flagT > 0 && this.flag !== 'GREEN' ? ` ${Math.ceil(this.flagT)}s` : ''), W / 2, 16);
    if (this.phase === 'lights') {
      ctx.fillStyle = '#e10600'; ctx.font = 'bold 44px sans-serif';
      ctx.fillText('● '.repeat(Math.max(1, Math.ceil(this.phaseT))) + ' 准备…', W / 2, H / 3);
    }

    // 超车模式提示
    const otZone = t.otZoneOf ? t.otZoneOf[p.idx] : -1;
    if (this.flag === 'GREEN' && this.session === 'race' && p.state === 'race' && !p.finished &&
        p.lap > 1 && otZone >= 0) {
      ctx.textAlign = 'center';
      if (p.overtakeOn) {
        ctx.fillStyle = '#4ade80'; ctx.font = 'bold 18px sans-serif';
        ctx.fillText('⚡ 超车模式已激活', W / 2, H - 96);
      } else if (p.otAllowed) {
        ctx.fillStyle = '#ffd23f'; ctx.font = 'bold 16px sans-serif';
        ctx.fillText('超车模式可用 — 按住 空格 / Shift', W / 2, H - 96);
      } else {
        ctx.fillStyle = '#9aa5b5'; ctx.font = '14px sans-serif';
        ctx.fillText('超车区：与前车差距需 ≤ 1.0s', W / 2, H - 96);
      }
    }

    // 进站状态
    if (p.state === 'pit') {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#2dd4bf'; ctx.font = 'bold 30px sans-serif';
      const txt = p.pitPhase === 'in' ? '驶入维修区…'
        : p.pitPhase === 'stop' ? `维修中 ${Math.max(0, p.pitT).toFixed(1)}s`
        : '驶出维修区（手动打方向）';
      ctx.fillText(txt, W / 2, H / 3 + 60);
    }

    // 维修区入口提示：进站不强制，由玩家手动打方向驶入
    if (this.session === 'race' && p.state === 'race' && !p.finished && this.flag !== 'RED' &&
        p.pitCool <= 0 && this.inIdxRange(t, p.idx, t.pitEnterIdx - 28, t.pitEnterIdx + 8)) {
      const f = { x: Math.cos(p.hd), y: Math.sin(p.hd) };
      const cross = f.x * t.ny[p.idx] - f.y * t.nx[p.idx];
      const arrow = cross >= 0 ? '→' : '←';
      const active = this.inPitEntryZone(t, p.idx);
      ctx.textAlign = 'center';
      ctx.fillStyle = active ? '#2dd4bf' : '#ffd23f';
      ctx.font = active ? 'bold 17px sans-serif' : '14px sans-serif';
      ctx.fillText(`维修区入口：按 ${arrow} 向内侧打方向可手动进站（不强制，直行即跳过）`, W / 2, H - 64);
    }

    // 维修区出站提示：需玩家手动打方向驶回赛道
    if (this.session === 'race' && p.state === 'pit' && p.pitPhase === 'out') {
      const f = { x: Math.cos(p.hd), y: Math.sin(p.hd) };
      const cross = f.x * (-t.ny[p.idx]) - f.y * (-t.nx[p.idx]);
      const arrow = cross >= 0 ? '→' : '←';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#2dd4bf'; ctx.font = 'bold 17px sans-serif';
      ctx.fillText(`出站：按 ${arrow} 向赛道方向打方向驶回赛道（油门前进，维修区限速）`, W / 2, H - 64);
    }

    // 消息
    let my = H * 0.32;
    ctx.font = 'bold 20px sans-serif';
    for (const m of this.msgs) {
      ctx.globalAlpha = clamp(m.t, 0, 1);
      ctx.fillStyle = m.color;
      ctx.fillText(m.text, W / 2, my);
      my += 30;
    }
    ctx.globalAlpha = 1;

    // 右侧小型积分榜
    ctx.textAlign = 'left'; ctx.font = '13px sans-serif';
    ctx.fillStyle = 'rgba(10,12,18,.65)'; ctx.fillRect(W - 160, 110, 146, 24 * Math.min(10, rank.length) + 8);
    rank.slice(0, 10).forEach((c, i) => {
      ctx.fillStyle = c.isPlayer ? '#ffd23f' : '#cfd6e2';
      ctx.fillText(`${i + 1}. ${c.name}`, W - 152, 116 + i * 24);
      ctx.fillStyle = '#7d8698';
      const g = i === 0 ? '' : `+${((rank[0].s - c.s) / 55).toFixed(1)}s`;
      ctx.fillText(g, W - 62, 116 + i * 24);
    });
  }

  drawMinimap(ctx, W, H, t) {
    const bw = 170, bh = 120, bx = W - bw - 16, by = H - bh - 16;
    ctx.fillStyle = 'rgba(10,12,18,.7)'; ctx.fillRect(bx, by, bw, bh);
    const b = t.bounds, pad = 12;
    const sc = Math.min((bw - pad * 2) / (b.maxX - b.minX), (bh - pad * 2) / (b.maxY - b.minY));
    const ox = bx + (bw - (b.maxX - b.minX) * sc) / 2 - b.minX * sc;
    const oy = by + (bh - (b.maxY - b.minY) * sc) / 2 - b.minY * sc;
    ctx.strokeStyle = '#4b5563'; ctx.lineWidth = 3;
    this.tracePath(ctx, t, p => [p.x * sc + ox, p.y * sc + oy]); ctx.stroke();
    for (const c of this.cars) {
      ctx.fillStyle = c.isPlayer ? '#ffd23f' : c.color;
      ctx.beginPath(); ctx.arc(c.x * sc + ox, c.y * sc + oy, c.isPlayer ? 4 : 2.5, 0, 7); ctx.fill();
    }
  }

  msg(text, color, dur) { this.msgs.push({ text, color, t: dur + 2, dur }); }

  /* ---------- 主循环 ---------- */
  loop(ts) {
    if (this.lastTs == null) this.lastTs = ts;
    let dt = Math.min(0.1, (ts - this.lastTs) / 1000);
    this.lastTs = ts;
    if (this.state === 'race_running') {
      this.accumulator += dt;
      const h = CFG.dt;
      let guard = 0;
      while (this.accumulator >= h && guard++ < 8) {
        this.step(h);
        this.accumulator -= h;
        if (this.state !== 'race_running') break;
      }
      // 消息计时
      for (const m of this.msgs) m.t -= dt;
      this.msgs = this.msgs.filter(m => m.t > 0);
    }
    this.render(dt);
    requestAnimationFrame(t2 => this.loop(t2));
  }
}

/* ================= 屏幕切换 ================= */
function showScreen(id) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('show', s.id === id);
}

/* ================= 启动 ================= */
const game = new Game();
game.stateName = 'menu';
showScreen('scr-menu');
document.getElementById('btn-cont').style.display = localStorage.getItem(CFG.SAVE_KEY) ? '' : 'none';

document.getElementById('btn-new').onclick = () => { localStorage.removeItem(CFG.SAVE_KEY); game.startSeason(false); };
document.getElementById('btn-cont').onclick = () => game.startSeason(true);
document.getElementById('btn-race').onclick = () => game.startRace();
document.getElementById('btn-next').onclick = () => { game.openWeekend(); };
document.getElementById('btn-home').onclick = () => { game.state = 'menu'; game.track = null; showScreen('scr-menu'); document.getElementById('btn-cont').style.display = 'none'; };

window.addEventListener('keydown', e => {
  if ((e.key === 'c' || e.key === 'C') && game.renderer) {
    game.camMode = game.camMode === 'chase' ? 'cockpit' : 'chase';
    game.camPos.set(game.player.x, 4, game.player.y);
    game.camLook.set(game.player.x, 2, game.player.y);
  }
});

requestAnimationFrame(t => game.loop(t));
