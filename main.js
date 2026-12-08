import * as THREE from './three.module.js';

/* ================================================================
   EMBERFALL — Last Light Tower Defense
   Fresh build for OpenGame Game Jam #1. All code, levels, enemies
   and systems written for this game. Three.js vendored locally.
   ================================================================ */

// ---------------- Config ----------------
const COLS = 16, ROWS = 10, CELL = 2;
const TOTAL_WAVES = 25;
const START_GOLD = 200, START_LIVES = 20;
const BUILD_COUNTDOWN = 15; // seconds between waves before auto-start

// Winding road the ember creatures follow (grid cells, col,row).
const PATH_CELLS = [[0,1],[13,1],[13,4],[2,4],[2,7],[13,7],[13,9],[15,9]];

const TOWERS = {
  arrow:  { name:'Arrow',  cost:50,  range:4.6, dmg:14,  rate:2.2,  color:0xd9903f, key:'1', desc:'Fast, cheap shots',   special:'—' },
  cannon: { name:'Cannon', cost:100, range:4.2, dmg:34,  rate:0.75, splash:1.9, color:0x9aa3b2, key:'2', desc:'Splash damage',     special:'Splash 1.9' },
  frost:  { name:'Frost',  cost:75,  range:4.4, dmg:6,   rate:1.1,  slow:0.5, slowDur:1.6, color:0x7dd7ff, key:'3', desc:'Slows enemies',    special:'Slow 50% · 1.6s' },
  sniper: { name:'Sniper', cost:150, range:8.5, dmg:110, rate:0.45, color:0x59c98a, key:'4', desc:'Long range, big hits', special:'—' },
  tesla:  { name:'Tesla',  cost:175, range:4.8, dmg:22,  rate:1.1,  chain:3, color:0xb678ff, key:'5', desc:'Chains lightning',  special:'Chains ×3' },
};
const TOWER_ORDER = ['arrow','cannon','frost','sniper','tesla'];
const DMG_MUL = [1, 1.7, 2.9];          // per level 1..3
const RANGE_MUL = [1, 1.08, 1.18];
const UPGRADE_COST_MUL = [0, 0.8, 1.4]; // level 2 costs 80% of base, level 3 costs 140%

const ENEMIES = {
  runner: { name:'Runner', hp:30,   speed:3.3, bounty:6,   leak:1, radius:0.45, scale:1.0, color:0xff7b2f },
  brute:  { name:'Brute',  hp:170,  speed:1.6, bounty:15,  leak:2, radius:0.7,  scale:1.5, color:0xc22e2e },
  swarm:  { name:'Swarm',  hp:13,   speed:2.7, bounty:3,   leak:1, radius:0.3,  scale:0.7, color:0xffb347 },
  boss:   { name:'Ember Lord', hp:2400, speed:1.05, bounty:150, leak:5, radius:1.1, scale:2.2, color:0x8b1e3f },
};

// ---------------- State ----------------
const S = {
  phase: 'menu',            // menu | playing | paused | won | lost
  wavePhase: 'build',       // build | wave
  wave: 0, gold: START_GOLD, lives: START_LIVES, score: 0,
  kills: 0, leaks: 0, wavesCleared: 0,
  speed: 1, muted: false,
  countdown: 0, spawnQueue: [], spawnTimer: 0, spawnInterval: 0.8,
  selectedType: 'arrow', selectedTower: null, hoverCell: null,
  time: 0, fpsEMA: 60,
};

const towers = [];   // {type,level,col,row,mesh,head,cool,invested,x,z,range,dmg,rate}
const enemies = [];  // {type,mesh,hp,maxHp,speed,baseSpeed,slowUntil,slowFactor,bounty,leak,wp,progress,barFg,barBg,alive,radius}
const projectiles = []; // pooled {mesh,active,target,tx,ty,tz,speed,dmg,splash,type,slow,slowDur}
const plotByKey = new Map(); // "col,row" -> plot mesh
const pathCellSet = new Set();

// ---------------- DOM ----------------
const $ = id => document.getElementById(id);
const hud = { gold:$('hud-gold'), lives:$('hud-lives'), wave:$('hud-wave'), score:$('hud-score'), foes:$('hud-foes'),
  preview:$('wave-preview'), countdown:$('countdown'), startWave:$('start-wave'),
  speedBtn:$('speed-btn'), pauseBtn:$('pause-btn'), muteBtn:$('mute-btn'),
  shop:$('shop'), selPanel:$('sel-panel'), toast:$('toast'), fps:$('fps') };

// ---------------- Audio (WebAudio bleeps, generated in code) ----------------
let AC = null, masterGain = null;
function audioInit(){
  if (AC) return;
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = AC.createGain(); masterGain.gain.value = 0.35; masterGain.connect(AC.destination);
  } catch(e){ AC = null; }
}
function beep(freq, dur, type, vol, slideTo){
  if (!AC || S.muted) return;
  const t = AC.currentTime;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
  g.gain.setValueAtTime(vol || 0.12, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(masterGain); o.start(t); o.stop(t + dur + 0.02);
}
let lastShootSnd = 0;
const sfx = {
  shoot(){ const n = S.time; if (n - lastShootSnd > 0.07){ lastShootSnd = n; beep(880, 0.06, 'square', 0.05, 520); } },
  cannon(){ beep(140, 0.22, 'sawtooth', 0.14, 45); },
  sniper(){ beep(1400, 0.1, 'square', 0.08, 300); },
  zap(){ beep(1900, 0.09, 'sawtooth', 0.07, 700); },
  frost(){ beep(1200, 0.14, 'sine', 0.08, 1800); },
  coin(){ beep(990, 0.07, 'sine', 0.09); setTimeout(()=>beep(1320, 0.09, 'sine', 0.09), 55); },
  leak(){ beep(220, 0.4, 'sawtooth', 0.16, 60); },
  wave(){ beep(330, 0.16, 'square', 0.1); setTimeout(()=>beep(495, 0.2, 'square', 0.1), 130); },
  clear(){ [523,659,784].forEach((f,i)=>setTimeout(()=>beep(f, 0.14, 'sine', 0.1), i*90)); },
  place(){ beep(420, 0.09, 'triangle', 0.12, 640); },
  upgrade(){ [523,784,1046].forEach((f,i)=>setTimeout(()=>beep(f, 0.1, 'triangle', 0.1), i*70)); },
  error(){ beep(160, 0.15, 'square', 0.1, 110); },
  win(){ [523,659,784,1046,1318].forEach((f,i)=>setTimeout(()=>beep(f, 0.22, 'triangle', 0.12), i*130)); },
  lose(){ [400,340,280,180].forEach((f,i)=>setTimeout(()=>beep(f, 0.3, 'sawtooth', 0.12), i*160)); },
};

// ---------------- Grid helpers ----------------
const gridToWorld = (col, row) => ({ x:(col - (COLS-1)/2) * CELL, z:(row - (ROWS-1)/2) * CELL });
const worldToGrid = (x, z) => ({ col: Math.round(x / CELL + (COLS-1)/2), row: Math.round(z / CELL + (ROWS-1)/2) });
const keyOf = (c, r) => c + ',' + r;

function computePathCells(){
  for (let i = 0; i < PATH_CELLS.length - 1; i++){
    const [c0,r0] = PATH_CELLS[i], [c1,r1] = PATH_CELLS[i+1];
    const dc = Math.sign(c1-c0), dr = Math.sign(r1-r0);
    let c = c0, r = r0;
    pathCellSet.add(keyOf(c,r));
    while (c !== c1 || r !== r1){ c += dc; r += dr; pathCellSet.add(keyOf(c,r)); }
  }
}
computePathCells();
const WAYPOINTS = PATH_CELLS.map(([c,r]) => gridToWorld(c,r));
const isPathCell = (c,r) => pathCellSet.has(keyOf(c,r));
const isPlotCell = (c,r) => c>=0 && c<COLS && r>=0 && r<ROWS && !isPathCell(c,r);
const CRYSTAL_CELL = PATH_CELLS[PATH_CELLS.length-1];

// ---------------- Three.js scene ----------------
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias:true, powerPreference:'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0918);
scene.fog = new THREE.FogExp2(0x14102e, 0.016);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
function layoutCamera(){
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  // Fit the 32 x 20 board: pull back on narrow screens so nothing clips.
  const fit = Math.max(1, 1.75 / camera.aspect);
  const d = 33 * fit;
  camera.position.set(0, d * 0.78, d * 0.62);
  camera.lookAt(0, 0, 0.6);
  camera.updateProjectionMatrix();
}
function resize(){
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  layoutCamera();
}
window.addEventListener('resize', resize);
resize();

// Lights
scene.add(new THREE.HemisphereLight(0x8a7dff, 0x1a0f2e, 0.85));
const sun = new THREE.DirectionalLight(0xffb36b, 1.5);
sun.position.set(14, 26, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -22; sun.shadow.camera.right = 22;
sun.shadow.camera.top = 16; sun.shadow.camera.bottom = -16;
sun.shadow.camera.far = 70; sun.shadow.bias = -0.0015;
scene.add(sun);
const crystalLight = new THREE.PointLight(0x7df9ff, 60, 16, 1.8);
crystalLight.position.set(0, 2.2, 0); // placed at crystal below
scene.add(crystalLight);
const torchLightA = new THREE.PointLight(0xff8c2f, 26, 12, 1.8);
torchLightA.position.set(-8, 2.5, -4); scene.add(torchLightA);
const torchLightB = new THREE.PointLight(0xff8c2f, 26, 12, 1.8);
torchLightB.position.set(8, 2.5, 4); scene.add(torchLightB);

// Shared materials / geometries (reused, not allocated per frame)
const MAT = {
  ground: new THREE.MeshStandardMaterial({ color:0x17142e, roughness:1 }),
  groundEdge: new THREE.MeshStandardMaterial({ color:0x100d24, roughness:1 }),
  path: new THREE.MeshStandardMaterial({ color:0x4a2c17, roughness:0.95, emissive:0x2a1400, emissiveIntensity:0.6 }),
  pathGlow: new THREE.MeshStandardMaterial({ color:0x7a3c00, emissive:0xff6a00, emissiveIntensity:1.4 }),
  plot: new THREE.MeshStandardMaterial({ color:0x221d45, roughness:0.9 }),
  plotEdge: new THREE.MeshStandardMaterial({ color:0x2e2760, roughness:0.9 }),
  crystal: new THREE.MeshStandardMaterial({ color:0x9ff6ff, emissive:0x35e0ff, emissiveIntensity:2.2, roughness:0.15, metalness:0.1 }),
  crystalBase: new THREE.MeshStandardMaterial({ color:0x2a2f45, roughness:0.6, metalness:0.5 }),
  wood: new THREE.MeshStandardMaterial({ color:0x6b4423, roughness:0.9 }),
  stone: new THREE.MeshStandardMaterial({ color:0x3a3f4a, roughness:0.85 }),
  iron: new THREE.MeshStandardMaterial({ color:0x565e6e, roughness:0.45, metalness:0.7 }),
};
const GEO = {
  box: new THREE.BoxGeometry(1,1,1),
  cyl: new THREE.CylinderGeometry(1,1,1,10),
  cone: new THREE.ConeGeometry(1,1,8),
  sph: new THREE.SphereGeometry(1,12,10),
  octa: new THREE.OctahedronGeometry(1,0),
  torus: new THREE.TorusGeometry(1,0.18,8,20),
  ring: new THREE.RingGeometry(0.92,1,40),
};

function box(mat, w,h,d, x,y,z, shadow=true){
  const m = new THREE.Mesh(GEO.box, mat);
  m.scale.set(w,h,d); m.position.set(x,y,z);
  m.castShadow = shadow; m.receiveShadow = true;
  return m;
}

// Ground
{
  const g = new THREE.Mesh(new THREE.PlaneGeometry(90, 60), MAT.ground);
  g.rotation.x = -Math.PI/2; g.position.y = -0.08; g.receiveShadow = true; scene.add(g);
  // distant dark hills (silhouette ring, cheap ambience)
  const hillMat = new THREE.MeshStandardMaterial({ color:0x0e0c20, roughness:1 });
  for (let i = 0; i < 14; i++){
    const a = (i/14) * Math.PI*2 + 0.2;
    const r = 34 + (i%3)*4;
    const h = new THREE.Mesh(GEO.cone, hillMat);
    h.scale.set(9 + (i%4)*3, 6 + (i%5)*3, 9);
    h.position.set(Math.cos(a)*r, 1.5, Math.sin(a)*r*0.7);
    scene.add(h);
  }
  // stars
  const starGeo = new THREE.BufferGeometry();
  const sp = new Float32Array(240*3);
  for (let i = 0; i < 240; i++){
    const a = Math.random()*Math.PI*2, e = 0.25 + Math.random()*1.1, r = 70;
    sp[i*3] = Math.cos(a)*Math.cos(e)*r; sp[i*3+1] = Math.sin(e)*r*0.6 + 4; sp[i*3+2] = Math.sin(a)*Math.cos(e)*r;
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color:0xcfd8ff, size:0.35, sizeAttenuation:true, fog:false })));
}

// Path tiles + glowing edge stones
{
  for (const k of pathCellSet){
    const [c,r] = k.split(',').map(Number);
    const w = gridToWorld(c,r);
    const t = box(MAT.path, CELL*0.98, 0.16, CELL*0.98, w.x, 0.02, w.z, false);
    t.receiveShadow = true; scene.add(t);
  }
  // ember glow dots along the path centreline
  const glowGeo = new THREE.SphereGeometry(0.09, 6, 6);
  const glowMat = new THREE.MeshBasicMaterial({ color:0xff7b1f });
  const glows = [];
  for (let i = 0; i < WAYPOINTS.length - 1; i++){
    const a = WAYPOINTS[i], b = WAYPOINTS[i+1];
    const len = Math.hypot(b.x-a.x, b.z-a.z), n = Math.floor(len / 1.6);
    for (let j = 1; j < n; j++){
      const m = new THREE.Mesh(glowGeo, glowMat);
      m.position.set(a.x + (b.x-a.x)*j/n, 0.14, a.z + (b.z-a.z)*j/n);
      scene.add(m); glows.push(m);
    }
  }
  S._pathGlows = glows;
}

// Build plots
{
  const plotGeo = new THREE.BoxGeometry(CELL*0.88, 0.22, CELL*0.88);
  for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++){
    if (!isPlotCell(c,r)) continue;
    const w = gridToWorld(c,r);
    const m = new THREE.Mesh(plotGeo, MAT.plot);
    m.position.set(w.x, 0.03, w.z); m.receiveShadow = true;
    m.userData = { col:c, row:r };
    scene.add(m); plotByKey.set(keyOf(c,r), m);
  }
}

// Crystal at the end of the road
const crystalGroup = new THREE.Group();
{
  const cw = gridToWorld(CRYSTAL_CELL[0], CRYSTAL_CELL[1]);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.9, 0.5, 8), MAT.crystalBase);
  base.position.y = 0.25; base.castShadow = true; crystalGroup.add(base);
  const cry = new THREE.Mesh(GEO.octa, MAT.crystal);
  cry.scale.set(1.05, 1.7, 1.05); cry.position.y = 2.1; cry.castShadow = true;
  crystalGroup.add(cry); S._crystalMesh = cry;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.09, 8, 40), MAT.crystal);
  ring.rotation.x = Math.PI/2; ring.position.y = 0.55; crystalGroup.add(ring);
  crystalGroup.position.set(cw.x, 0, cw.z);
  scene.add(crystalGroup);
  crystalLight.position.set(cw.x, 2.6, cw.z);
}

// Torches flanking the road
const torchFlames = [];
{
  const torchSpots = [[1,0],[12,0],[12,5],[3,5],[3,8],[12,8],[14,8]];
  const flameGeo = new THREE.ConeGeometry(0.22, 0.6, 8);
  const flameMat = new THREE.MeshBasicMaterial({ color:0xffa62b });
  const postMat = MAT.wood;
  for (const [c,r] of torchSpots){
    if (isPathCell(c,r)) continue;
    const w = gridToWorld(c,r);
    const g = new THREE.Group();
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09,0.12,1.5,6), postMat);
    post.position.y = 0.75; post.castShadow = true; g.add(post);
    const fl = new THREE.Mesh(flameGeo, flameMat);
    fl.position.y = 1.75; g.add(fl); torchFlames.push(fl);
    g.position.set(w.x, 0, w.z); scene.add(g);
  }
}

// Hover highlight + range ring
const hoverMesh = new THREE.Mesh(new THREE.BoxGeometry(CELL*0.92, 0.3, CELL*0.92),
  new THREE.MeshBasicMaterial({ color:0x7dff9a, transparent:true, opacity:0.35, depthWrite:false }));
hoverMesh.visible = false; scene.add(hoverMesh);
const rangeRing = new THREE.Mesh(GEO.ring,
  new THREE.MeshBasicMaterial({ color:0xffd166, transparent:true, opacity:0.55, side:THREE.DoubleSide, depthWrite:false }));
rangeRing.rotation.x = -Math.PI/2; rangeRing.position.y = 0.12; rangeRing.visible = false; scene.add(rangeRing);

// ---------------- Particles (fixed pool, no per-frame allocation) ----------------
const PMAX = 500;
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(PMAX*3), pCol = new Float32Array(PMAX*3);
const pVel = new Float32Array(PMAX*3), pLife = new Float32Array(PMAX), pMaxLife = new Float32Array(PMAX);
for (let i = 0; i < PMAX; i++){ pPos[i*3+1] = -999; }
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const points = new THREE.Points(pGeo, new THREE.PointsMaterial({ size:0.32, vertexColors:true, transparent:true, opacity:0.95, depthWrite:false, blending:THREE.AdditiveBlending }));
points.frustumCulled = false; scene.add(points);
let pCursor = 0;
const _tmpColor = new THREE.Color();
function spawnBurst(x, y, z, hex, count, speed, up){
  _tmpColor.setHex(hex);
  for (let n = 0; n < count; n++){
    const i = pCursor; pCursor = (pCursor + 1) % PMAX;
    pPos[i*3] = x; pPos[i*3+1] = y; pPos[i*3+2] = z;
    const a = Math.random()*Math.PI*2, e = Math.random()*Math.PI - Math.PI/2;
    const s = speed * (0.4 + Math.random()*0.8);
    pVel[i*3] = Math.cos(a)*Math.cos(e)*s; pVel[i*3+1] = Math.abs(Math.sin(e))*s*0.7 + (up||1); pVel[i*3+2] = Math.sin(a)*Math.cos(e)*s;
    pCol[i*3] = _tmpColor.r; pCol[i*3+1] = _tmpColor.g; pCol[i*3+2] = _tmpColor.b;
    pLife[i] = pMaxLife[i] = 0.45 + Math.random()*0.4;
  }
}
function updateParticles(dt){
  for (let i = 0; i < PMAX; i++){
    if (pLife[i] <= 0) continue;
    pLife[i] -= dt;
    if (pLife[i] <= 0){ pPos[i*3+1] = -999; continue; }
    pVel[i*3+1] -= 3.5 * dt;
    pPos[i*3] += pVel[i*3]*dt; pPos[i*3+1] += pVel[i*3+1]*dt; pPos[i*3+2] += pVel[i*3+2]*dt;
    if (pPos[i*3+1] < 0.05){ pPos[i*3+1] = 0.05; pVel[i*3+1] *= -0.3; }
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

// Ambient drifting embers (atmosphere)
const EMBER_N = 90;
const emberGeo = new THREE.BufferGeometry();
const emberPos = new Float32Array(EMBER_N*3);
const emberVel = new Float32Array(EMBER_N);
for (let i = 0; i < EMBER_N; i++){
  emberPos[i*3] = (Math.random()-0.5)*36; emberPos[i*3+1] = Math.random()*7; emberPos[i*3+2] = (Math.random()-0.5)*22;
  emberVel[i] = 0.3 + Math.random()*0.7;
}
emberGeo.setAttribute('position', new THREE.BufferAttribute(emberPos, 3));
const emberPts = new THREE.Points(emberGeo, new THREE.PointsMaterial({ color:0xff9a3c, size:0.14, transparent:true, opacity:0.8, depthWrite:false, blending:THREE.AdditiveBlending }));
emberPts.frustumCulled = false; scene.add(emberPts);
function updateEmbers(dt){
  for (let i = 0; i < EMBER_N; i++){
    emberPos[i*3+1] += emberVel[i]*dt;
    emberPos[i*3] += Math.sin(S.time*0.7 + i)*0.12*dt;
    if (emberPos[i*3+1] > 8){ emberPos[i*3+1] = 0.2; emberPos[i*3] = (Math.random()-0.5)*36; emberPos[i*3+2] = (Math.random()-0.5)*22; }
  }
  emberGeo.attributes.position.needsUpdate = true;
}

// ---------------- Lightning pool (Tesla) ----------------
const lightningPool = [];
for (let i = 0; i < 10; i++){
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(5*3), 3));
  const mat = new THREE.LineBasicMaterial({ color:0xc9a0ff, transparent:true, opacity:0 });
  const line = new THREE.Line(g, mat); line.frustumCulled = false; scene.add(line);
  lightningPool.push({ line, life:0 });
}
let boltCursor = 0;
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();
function fireBolt(ax, ay, az, bx, by, bz){
  const b = lightningPool[boltCursor]; boltCursor = (boltCursor+1) % lightningPool.length;
  const pos = b.line.geometry.attributes.position.array;
  for (let i = 0; i < 5; i++){
    const t = i/4;
    pos[i*3]   = ax + (bx-ax)*t + (i>0 && i<4 ? (Math.random()-0.5)*0.7 : 0);
    pos[i*3+1] = ay + (by-ay)*t + (i>0 && i<4 ? Math.random()*0.5 : 0);
    pos[i*3+2] = az + (bz-az)*t + (i>0 && i<4 ? (Math.random()-0.5)*0.7 : 0);
  }
  b.line.geometry.attributes.position.needsUpdate = true;
  b.line.material.opacity = 0.95; b.life = 0.18;
}
function updateBolts(dt){
  for (const b of lightningPool){
    if (b.life <= 0) continue;
    b.life -= dt;
    b.line.material.opacity = Math.max(0, b.life / 0.18) * 0.95;
  }
}

// ---------------- Projectile pool ----------------
const PROJ_N = 48;
for (let i = 0; i < PROJ_N; i++){
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6),
    new THREE.MeshBasicMaterial({ color:0xffffff }));
  mesh.visible = false; scene.add(mesh);
  projectiles.push({ mesh, active:false, target:null, tx:0, ty:0, tz:0, speed:18, dmg:0, splash:0, type:'arrow', slow:0, slowDur:0 });
}
function fireProjectile(tower, target){
  const cfg = TOWERS[tower.type];
  let p = null;
  for (let i = 0; i < PROJ_N; i++) if (!projectiles[i].active){ p = projectiles[i]; break; }
  if (!p) return;
  p.active = true; p.target = target; p.dmg = tower.dmg; p.splash = cfg.splash || 0;
  p.type = tower.type; p.slow = cfg.slow || 0; p.slowDur = cfg.slowDur || 0;
  p.speed = tower.type === 'sniper' ? 34 : 16;
  p.mesh.material.color.setHex(tower.type === 'cannon' ? 0xffb347 : tower.type === 'sniper' ? 0xbfffd9 : 0xffe08a);
  p.mesh.position.set(tower.x, 1.6, tower.z);
  p.mesh.visible = true;
}
function updateProjectiles(dt){
  for (const p of projectiles){
    if (!p.active) continue;
    if (p.target && p.target.alive){
      p.tx = p.target.mesh.position.x; p.ty = 0.9 * p.target.scaleY; p.tz = p.target.mesh.position.z;
    }
    _v1.set(p.tx - p.mesh.position.x, p.ty - p.mesh.position.y, p.tz - p.mesh.position.z);
    const dist = _v1.length();
    const step = p.speed * dt;
    if (dist <= step + 0.15){
      p.active = false; p.mesh.visible = false;
      impactProjectile(p);
    } else {
      _v1.multiplyScalar(step / dist);
      p.mesh.position.add(_v1);
    }
  }
}
function impactProjectile(p){
  if (p.splash > 0){
    spawnBurst(p.tx, 0.6, p.tz, 0xff8c2f, 14, 4, 2.5);
    for (const e of enemies){
      if (!e.alive) continue;
      const d = Math.hypot(e.mesh.position.x - p.tx, e.mesh.position.z - p.tz);
      if (d <= p.splash + e.radius) damageEnemy(e, p.dmg, p);
    }
    sfx.cannon();
  } else if (p.target && p.target.alive){
    damageEnemy(p.target, p.dmg, p);
    if (p.slow > 0){
      p.target.slowFactor = p.slow; p.target.slowUntil = S.time + p.slowDur;
      spawnBurst(p.tx, 0.8, p.tz, 0x7dd7ff, 6, 2, 1);
    }
  }
}

// ---------------- Towers ----------------
function towerStats(type, level){
  const cfg = TOWERS[type];
  return {
    range: cfg.range * RANGE_MUL[level-1],
    dmg: Math.round(cfg.dmg * DMG_MUL[level-1]),
    rate: cfg.rate * (1 + 0.12*(level-1)),
  };
}
function upgradeCost(type, level){ // cost to go from `level` to `level+1`
  return Math.round(TOWERS[type].cost * UPGRADE_COST_MUL[level]);
}
function buildTowerMesh(type){
  const cfg = TOWERS[type];
  const g = new THREE.Group();
  const tint = new THREE.MeshStandardMaterial({ color:cfg.color, roughness:0.55, metalness:0.25, emissive:cfg.color, emissiveIntensity:0.25 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.9, 0.55, 8), MAT.stone);
  base.position.y = 0.28; base.castShadow = true; g.add(base);
  const head = new THREE.Group(); head.position.y = 0.6; g.add(head);
  if (type === 'arrow'){
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16,0.2,0.9,6), MAT.wood);
    post.position.y = 0.45; post.castShadow = true; head.add(post);
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.07, 6, 14, Math.PI), tint);
    bow.position.y = 1.0; bow.rotation.z = Math.PI/2; head.add(bow);
    const tip = box(tint, 0.5, 0.08, 0.08, 0.3, 1.0, 0, false); head.add(tip);
  } else if (type === 'cannon'){
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), MAT.iron);
    body.position.y = 0.35; body.castShadow = true; head.add(body);
    const barrel = box(MAT.iron, 1.1, 0.3, 0.3, 0.55, 0.45, 0, false); barrel.castShadow = true; head.add(barrel);
    const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.2,0.2,0.25,8), tint);
    muzzle.rotation.z = Math.PI/2; muzzle.position.set(1.1, 0.45, 0); head.add(muzzle);
  } else if (type === 'frost'){
    const shard = new THREE.Mesh(GEO.octa, new THREE.MeshStandardMaterial({ color:0xbfefff, emissive:0x4fc3ff, emissiveIntensity:1.6, roughness:0.1 }));
    shard.scale.set(0.55, 1.0, 0.55); shard.position.y = 0.75; shard.castShadow = true; head.add(shard);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.06, 6, 20), tint);
    ring.rotation.x = Math.PI/2; ring.position.y = 0.15; head.add(ring);
  } else if (type === 'sniper'){
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12,0.16,1.5,6), MAT.iron);
    post.position.y = 0.75; post.castShadow = true; head.add(post);
    const scope = box(MAT.iron, 1.5, 0.16, 0.16, 0.5, 1.55, 0, false); head.add(scope);
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color:0x7dff9a }));
    lens.position.set(1.28, 1.55, 0); head.add(lens);
  } else if (type === 'tesla'){
    const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.3,0.45,1.0,8), tint);
    coil.position.y = 0.5; coil.castShadow = true; head.add(coil);
    for (let i = 0; i < 3; i++){
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 6, 16), MAT.iron);
      r.rotation.x = Math.PI/2; r.position.y = 0.25 + i*0.32; head.add(r);
    }
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8),
      new THREE.MeshStandardMaterial({ color:0xe0c2ff, emissive:0xb678ff, emissiveIntensity:2.2 }));
    orb.position.y = 1.25; head.add(orb);
  }
  // level pips (gold beads on the base rim)
  const pips = new THREE.Group();
  const pipGeo = new THREE.SphereGeometry(0.11, 8, 6);
  const pipMat = new THREE.MeshBasicMaterial({ color:0xffd166 });
  for (let i = 0; i < 3; i++){
    const pip = new THREE.Mesh(pipGeo, pipMat);
    const a = -0.5 + i*0.5;
    pip.position.set(Math.sin(a)*0.78, 0.62, Math.cos(a)*0.78);
    pip.visible = false; pips.add(pip);
  }
  g.add(pips); g.userData.pips = pips;
  return { group:g, head };
}
function setTowerLevelVisual(t){
  const pips = t.mesh.userData.pips;
  pips.children.forEach((pip, i) => { pip.visible = i < t.level; });
  t.mesh.scale.setScalar(1 + 0.08*(t.level-1));
}
function placeTower(col, row){
  const cfg = TOWERS[S.selectedType];
  if (!isPlotCell(col, row)){ toast('No road building — pick a glowing plot.'); sfx.error(); return false; }
  if (towers.some(t => t.col === col && t.row === row)){ toast('A tower already stands there.'); sfx.error(); return false; }
  if (S.gold < cfg.cost){ toast('Not enough gold for a ' + cfg.name + ' tower.'); sfx.error(); return false; }
  const w = gridToWorld(col, row);
  const { group, head } = buildTowerMesh(S.selectedType);
  group.position.set(w.x, 0, w.z);
  scene.add(group);
  const st = towerStats(S.selectedType, 1);
  const t = { type:S.selectedType, level:1, col, row, mesh:group, head, cool:0,
    invested:cfg.cost, x:w.x, z:w.z, range:st.range, dmg:st.dmg, rate:st.rate };
  towers.push(t);
  S.gold -= cfg.cost;
  spawnBurst(w.x, 0.8, w.z, 0xffd166, 12, 3, 2);
  sfx.place();
  updateHUD(); refreshShop();
  return true;
}
function selectTower(t){
  S.selectedTower = t;
  if (t) showRangeRing(t.x, t.z, t.range);
  else hideRangeRing();
  renderSelPanel();
}
function upgradeSelected(){
  const t = S.selectedTower; if (!t) return;
  if (t.level >= 3){ toast('Already at max level.'); return; }
  const cost = upgradeCost(t.type, t.level);
  if (S.gold < cost){ toast('Not enough gold to upgrade.'); sfx.error(); return; }
  S.gold -= cost; t.invested += cost; t.level++;
  const st = towerStats(t.type, t.level);
  t.range = st.range; t.dmg = st.dmg; t.rate = st.rate;
  setTowerLevelVisual(t);
  showRangeRing(t.x, t.z, t.range);
  spawnBurst(t.x, 1.2, t.z, 0xffd166, 16, 3.5, 2.5);
  sfx.upgrade();
  updateHUD(); renderSelPanel(); refreshShop();
}
function sellSelected(){
  const t = S.selectedTower; if (!t) return;
  const value = Math.floor(t.invested * 0.7);
  S.gold += value;
  scene.remove(t.mesh);
  towers.splice(towers.indexOf(t), 1);
  spawnBurst(t.x, 0.8, t.z, 0xffd166, 10, 3, 2);
  sfx.coin();
  toast('Sold for ' + value + ' gold.');
  selectTower(null);
  updateHUD(); refreshShop();
}
function showRangeRing(x, z, range){
  rangeRing.visible = true;
  rangeRing.position.set(x, 0.12, z);
  rangeRing.scale.setScalar(range);
}
function hideRangeRing(){ rangeRing.visible = false; }

// Tower combat: pick furthest-along enemy in range, fire on cooldown.
const _ePos = new THREE.Vector3();
function updateTowers(dt){
  for (const t of towers){
    t.cool -= dt;
    let best = null, bestProg = -1;
    for (const e of enemies){
      if (!e.alive) continue;
      const dx = e.mesh.position.x - t.x, dz = e.mesh.position.z - t.z;
      if (dx*dx + dz*dz > t.range*t.range) continue;
      if (e.progress > bestProg){ bestProg = e.progress; best = e; }
    }
    if (best){
      _ePos.copy(best.mesh.position);
      t.head.lookAt(_ePos.x, 0.9, _ePos.z);
      if (t.cool <= 0){
        t.cool = 1 / t.rate;
        const cfg = TOWERS[t.type];
        if (t.type === 'tesla'){
          // chain lightning: instant hits on up to N nearest to the first target
          let from = best, remaining = cfg.chain, lastX = t.x, lastY = 1.6, lastZ = t.z;
          const hit = new Set();
          while (from && remaining > 0){
            damageEnemy(from, t.dmg);
            fireBolt(lastX, lastY, lastZ, from.mesh.position.x, 0.9, from.mesh.position.z);
            spawnBurst(from.mesh.position.x, 0.9, from.mesh.position.z, 0xb678ff, 5, 2.5, 1.5);
            hit.add(from);
            lastX = from.mesh.position.x; lastY = 0.9; lastZ = from.mesh.position.z;
            remaining--;
            let nx = null, nd = 2.8*2.8;
            for (const e of enemies){
              if (!e.alive || hit.has(e)) continue;
              const d = (e.mesh.position.x-lastX)**2 + (e.mesh.position.z-lastZ)**2;
              if (d < nd){ nd = d; nx = e; }
            }
            from = nx;
          }
          sfx.zap();
        } else if (t.type === 'frost'){
          damageEnemy(best, t.dmg);
          best.slowFactor = cfg.slow; best.slowUntil = S.time + cfg.slowDur;
          spawnBurst(best.mesh.position.x, 0.9, best.mesh.position.z, 0x7dd7ff, 8, 2.5, 1.5);
          sfx.frost();
        } else {
          fireProjectile(t, best);
          if (t.type === 'sniper') sfx.sniper(); else sfx.shoot();
        }
      }
    }
  }
}

// ---------------- Enemies ----------------
function buildEnemyMesh(type){
  const cfg = ENEMIES[type];
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color:cfg.color, roughness:0.6, emissive:cfg.color, emissiveIntensity:0.35 });
  const s = cfg.scale;
  if (type === 'runner'){
    const body = new THREE.Mesh(GEO.sph, mat); body.scale.set(0.42*s, 0.34*s, 0.5*s); body.position.y = 0.4*s; body.castShadow = true; g.add(body);
    const spike = new THREE.Mesh(GEO.cone, mat); spike.scale.set(0.22*s, 0.5*s, 0.22*s); spike.rotation.x = Math.PI/2; spike.position.set(0, 0.45*s, 0.45*s); g.add(spike);
  } else if (type === 'brute'){
    const body = new THREE.Mesh(GEO.box, mat); body.scale.set(0.85*s, 0.7*s, 0.85*s); body.position.y = 0.45*s; body.castShadow = true; g.add(body);
    for (let i = -1; i <= 1; i++){
      const spike = new THREE.Mesh(GEO.cone, mat); spike.scale.set(0.16*s, 0.45*s, 0.16*s); spike.position.set(i*0.3*s, 0.95*s, 0); g.add(spike);
    }
  } else if (type === 'swarm'){
    const body = new THREE.Mesh(GEO.sph, mat); body.scale.set(0.3*s, 0.24*s, 0.3*s); body.position.y = 0.28*s; body.castShadow = true; g.add(body);
  } else { // boss
    const body = new THREE.Mesh(GEO.sph, mat); body.scale.set(1.0*s, 0.85*s, 1.0*s); body.position.y = 0.9*s; body.castShadow = true; g.add(body);
    const crownMat = new THREE.MeshStandardMaterial({ color:0xffd166, emissive:0xff8c2f, emissiveIntensity:0.9, roughness:0.4 });
    for (let i = 0; i < 5; i++){
      const a = (i/5)*Math.PI*2;
      const spike = new THREE.Mesh(GEO.cone, crownMat);
      spike.scale.set(0.18*s, 0.7*s, 0.18*s);
      spike.position.set(Math.cos(a)*0.55*s, 1.7*s, Math.sin(a)*0.55*s);
      g.add(spike);
    }
  }
  // glowing eyes (face +z travel direction; group rotates to face motion)
  const eyeMat = new THREE.MeshBasicMaterial({ color:0xffe9a8 });
  for (const sx of [-1, 1]){
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.09*s, 6, 6), eyeMat);
    eye.position.set(sx*0.16*s, (type==='brute'?0.55:0.5)*s, 0.42*s);
    g.add(eye);
  }
  // HP bar (billboarded planes, only boss + brutes get one to keep the field readable)
  let barFg = null, barBg = null;
  if (type === 'boss' || type === 'brute'){
    const barG = new THREE.Group();
    barBg = new THREE.Mesh(new THREE.PlaneGeometry(1.5*s, 0.16), new THREE.MeshBasicMaterial({ color:0x1a0a12, transparent:true, opacity:0.85, depthWrite:false }));
    barFg = new THREE.Mesh(new THREE.PlaneGeometry(1.5*s, 0.16), new THREE.MeshBasicMaterial({ color:0x7dff9a, transparent:true, opacity:0.95, depthWrite:false }));
    barFg.position.z = 0.01;
    barG.add(barBg); barG.add(barFg);
    barG.position.y = (type === 'boss' ? 2.3 : 1.15) * s;
    g.add(barG);
    g.userData.barG = barG; g.userData.barFg = barFg;
  }
  return { group:g, barFg };
}
function spawnEnemy(type, wave){
  const cfg = ENEMIES[type];
  const hpMul = type === 'boss' ? 1 + 0.30*(wave-1) : 1 + 0.22*(wave-1);
  const hp = Math.round(cfg.hp * hpMul);
  const { group, barFg } = buildEnemyMesh(type);
  const start = WAYPOINTS[0];
  group.position.set(start.x, 0, start.z);
  scene.add(group);
  const e = { type, mesh:group, hp, maxHp:hp,
    baseSpeed: cfg.speed * (1 + Math.min(0.25, 0.008*wave)),
    speed: cfg.speed, slowUntil:0, slowFactor:1,
    bounty: cfg.bounty, leak: cfg.leak, wp:1, progress:0,
    barFg, alive:true, radius: cfg.radius, scaleY: cfg.scale,
    wobble: Math.random()*Math.PI*2 };
  enemies.push(e);
  return e;
}
function damageEnemy(e, dmg){
  if (!e.alive) return;
  e.hp -= dmg;
  if (e.barFg){
    const f = Math.max(0, e.hp / e.maxHp);
    e.barFg.scale.x = f;
    e.barFg.position.x = -0.75 * e.scaleY * (1 - f);
    e.barFg.material.color.setHex(f > 0.5 ? 0x7dff9a : f > 0.25 ? 0xffd166 : 0xff4d4d);
  }
  if (e.hp <= 0) killEnemy(e);
}
function killEnemy(e){
  e.alive = false;
  S.gold += e.bounty; S.score += 10 + e.bounty; S.kills++;
  spawnBurst(e.mesh.position.x, 0.8, e.mesh.position.z, ENEMIES[e.type].color, e.type === 'boss' ? 40 : 12, e.type === 'boss' ? 6 : 4, 2.5);
  if (e.type === 'boss'){ sfx.clear(); toast('🔥 EMBER LORD SLAIN! +' + e.bounty + ' gold'); }
  else if (Math.random() < 0.25) sfx.coin();
  scene.remove(e.mesh);
}
function leakEnemy(e){
  e.alive = false;
  S.lives -= e.leak; S.leaks++;
  spawnBurst(e.mesh.position.x, 1.5, e.mesh.position.z, 0x35e0ff, 18, 4, 3);
  crystalLight.intensity = 110;
  sfx.leak();
  toast('💧 An ember reached the crystal! −' + e.leak + ' ' + (e.leak === 1 ? 'life' : 'lives'));
  scene.remove(e.mesh);
  updateHUD();
  if (S.lives <= 0) endGame(false);
}
function updateEnemies(dt){
  const end = WAYPOINTS[WAYPOINTS.length-1];
  for (let i = enemies.length - 1; i >= 0; i--){
    const e = enemies[i];
    if (!e.alive){ enemies.splice(i, 1); continue; }
    const slowed = S.time < e.slowUntil;
    const sp = e.baseSpeed * (slowed ? e.slowFactor : 1);
    const target = WAYPOINTS[e.wp];
    const dx = target.x - e.mesh.position.x, dz = target.z - e.mesh.position.z;
    const dist = Math.hypot(dx, dz);
    const step = sp * dt;
    if (dist <= step){
      e.mesh.position.x = target.x; e.mesh.position.z = target.z;
      e.wp++;
      if (e.wp >= WAYPOINTS.length){ leakEnemy(e); enemies.splice(i, 1); continue; }
    } else {
      e.mesh.position.x += dx/dist * step;
      e.mesh.position.z += dz/dist * step;
      e.progress += step;
      // face travel direction + a little bob
      e.mesh.rotation.y = Math.atan2(dx, dz);
      e.wobble += dt * 8;
      e.mesh.position.y = Math.abs(Math.sin(e.wobble)) * 0.06;
      if (slowed) e.mesh.position.y = 0; // shiver instead of bob
    }
    if (e.mesh.userData.barG) e.mesh.userData.barG.quaternion.copy(camera.quaternion);
  }
}

// ---------------- Waves ----------------
function waveComp(n){
  const list = [];
  const runners = 5 + n;
  const brutes = n >= 3 ? Math.floor(n * 0.7) : 0;
  const swarms = n >= 4 ? n * 2 : 0;
  // Interleave so the mix arrives in small groups, not one type at a time.
  let r = runners, b = brutes, s = swarms;
  while (r > 0 || b > 0 || s > 0){
    for (let k = 0; k < 2 && r > 0; k++){ list.push('runner'); r--; }
    if (b > 0){ list.push('brute'); b--; }
    for (let k = 0; k < 3 && s > 0; k++){ list.push('swarm'); s--; }
  }
  if (n % 5 === 0) list.push('boss'); // boss walks in last
  return list;
}
function wavePreviewText(n){
  const comp = waveComp(n);
  const counts = {};
  for (const t of comp) counts[t] = (counts[t] || 0) + 1;
  const parts = [];
  for (const t of ['swarm','runner','brute','boss']){
    if (counts[t]) parts.push(counts[t] + ' × ' + ENEMIES[t].name + (counts[t] > 1 && t !== 'boss' ? 's' : ''));
  }
  return parts.join(' · ');
}
function startWave(){
  if (S.phase !== 'playing' || S.wavePhase !== 'build') return;
  S.wave++;
  S.wavePhase = 'wave';
  S.spawnQueue = waveComp(S.wave);
  S.spawnInterval = Math.max(0.35, 0.85 - S.wave * 0.02);
  S.spawnTimer = 0.4;
  hud.startWave.disabled = true;
  hud.countdown.textContent = '';
  sfx.wave();
  toast('⚔ Wave ' + S.wave + ' — ' + S.spawnQueue.length + ' embers incoming!');
  updateHUD();
}
function endWaveCheck(){
  if (S.wavePhase !== 'wave') return;
  if (S.spawnQueue.length === 0 && enemies.length === 0){
    const bonus = 20 + S.wave * 2;
    S.gold += bonus; S.score += 100 * S.wave; S.wavesCleared = S.wave;
    sfx.clear();
    if (S.wave >= TOTAL_WAVES){ endGame(true); return; }
    S.wavePhase = 'build';
    S.countdown = BUILD_COUNTDOWN;
    toast('✦ Wave ' + S.wave + ' cleared! +' + bonus + ' gold bonus');
    updateHUD();
  }
}
function updateSpawning(dt){
  if (S.wavePhase !== 'wave') return;
  if (S.spawnQueue.length > 0){
    S.spawnTimer -= dt;
    if (S.spawnTimer <= 0){
      S.spawnTimer = S.spawnInterval;
      spawnEnemy(S.spawnQueue.shift(), S.wave);
      updateHUD();
    }
  }
}

// ---------------- Game flow ----------------
function endGame(won){
  S.phase = won ? 'won' : 'lost';
  S.wavePhase = 'build';
  hud.startWave.disabled = true;
  $('end-title').textContent = won ? '🏆 THE LIGHT ENDURES' : '🌑 THE CRYSTAL FALLS';
  $('end-text').textContent = won
    ? 'Twenty-five waves broken against your towers. The crystal burns on — dawn belongs to you.'
    : 'The ember tide overwhelmed the last light on wave ' + Math.max(1, S.wave) + '. Regroup and try again.';
  $('end-score').textContent = S.score;
  $('end-waves').textContent = S.wavesCleared;
  $('end-kills').textContent = S.kills;
  $('end-leaks').textContent = S.leaks;
  $('end-overlay').classList.remove('hidden');
  if (won) sfx.win(); else sfx.lose();
  updateHUD();
}
function resetGame(){
  for (const e of enemies) scene.remove(e.mesh);
  enemies.length = 0;
  for (const t of towers) scene.remove(t.mesh);
  towers.length = 0;
  for (const p of projectiles){ p.active = false; p.mesh.visible = false; }
  for (const b of lightningPool){ b.life = 0; b.line.material.opacity = 0; }
  S.wave = 0; S.gold = START_GOLD; S.lives = START_LIVES; S.score = 0;
  S.kills = 0; S.leaks = 0; S.wavesCleared = 0;
  S.wavePhase = 'build'; S.countdown = BUILD_COUNTDOWN; S.spawnQueue = [];
  S.selectedTower = null; S.selectedType = 'arrow';
  $('end-overlay').classList.add('hidden');
  $('pause-overlay').classList.add('hidden');
  selectTower(null);
  updateHUD(); refreshShop(); renderSelPanel();
}
function startGame(){
  audioInit();
  if (AC && AC.state === 'suspended') AC.resume();
  $('menu-overlay').classList.add('hidden');
  resetGame();
  S.phase = 'playing';
  updateHUD();
  toast('Build your towers, then start Wave 1!');
}
function togglePause(){
  if (S.phase === 'playing'){ S.phase = 'paused'; $('pause-overlay').classList.remove('hidden'); }
  else if (S.phase === 'paused'){ S.phase = 'playing'; $('pause-overlay').classList.add('hidden'); }
}
function toggleSpeed(){
  S.speed = S.speed === 1 ? 2 : 1;
  hud.speedBtn.textContent = S.speed === 1 ? '▶▶' : '▶▶▶▶';
  hud.speedBtn.classList.toggle('active', S.speed === 2);
  hud.speedBtn.title = 'Game speed (F): ' + S.speed + 'x';
}
function toggleMute(){
  S.muted = !S.muted;
  hud.muteBtn.textContent = S.muted ? '🔇' : '🔊';
  hud.muteBtn.classList.toggle('active', S.muted);
}

// ---------------- HUD ----------------
let toastTimer = 0;
function toast(msg){
  hud.toast.textContent = msg;
  hud.toast.style.opacity = 1;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { hud.toast.style.opacity = 0; }, 2400);
}
function updateHUD(){
  hud.gold.textContent = S.gold;
  hud.lives.textContent = S.lives;
  hud.wave.textContent = (S.wave === 0 ? '–' : S.wave) + ' / ' + TOTAL_WAVES;
  hud.score.textContent = S.score;
  hud.foes.textContent = S.spawnQueue.length + enemies.length;
  if (S.phase === 'playing'){
    if (S.wavePhase === 'build'){
      hud.preview.innerHTML = 'Next wave <b>#' + (S.wave + 1) + '</b>: ' + wavePreviewText(S.wave + 1);
      hud.startWave.style.display = '';
      hud.startWave.disabled = false;
      hud.startWave.innerHTML = '▶ START WAVE ' + (S.wave + 1) + ' <span style="font-weight:400;font-size:12px">(Space)</span>';
      hud.countdown.textContent = 'Auto-starts in ' + Math.ceil(S.countdown) + 's';
    } else {
      hud.preview.innerHTML = 'Wave <b>#' + S.wave + '</b> in progress — hold the road!';
      hud.startWave.style.display = 'none';
      hud.startWave.disabled = true;
      hud.countdown.textContent = '';
    }
  }
}
function buildShop(){
  hud.shop.innerHTML = '';
  for (const type of TOWER_ORDER){
    const cfg = TOWERS[type];
    const b = document.createElement('button');
    b.className = 'tower-btn'; b.dataset.tower = type;
    b.innerHTML = '<span class="dot" style="background:#' + cfg.color.toString(16).padStart(6,'0') + '"></span>' +
      '<span class="tname">' + cfg.name + '</span><span class="key">' + cfg.key + '</span>' +
      '<div class="cost">◆ ' + cfg.cost + ' gold</div><div class="desc">' + cfg.desc + '</div>';
    b.addEventListener('click', () => { selectTowerType(type); });
    hud.shop.appendChild(b);
  }
  refreshShop();
}
function refreshShop(){
  for (const b of hud.shop.children){
    const type = b.dataset.tower;
    b.classList.toggle('selected', S.selectedType === type && !S.selectedTower);
    b.classList.toggle('cant', S.gold < TOWERS[type].cost);
  }
}
function selectTowerType(type){
  S.selectedType = type;
  selectTower(null);
  refreshShop();
}
function renderSelPanel(){
  const t = S.selectedTower;
  if (!t){ hud.selPanel.classList.add('hidden'); return; }
  const cfg = TOWERS[t.type];
  hud.selPanel.classList.remove('hidden');
  $('sel-name').textContent = cfg.name + ' Tower';
  $('sel-lvl').textContent = 'LEVEL ' + t.level + ' ' + '★'.repeat(t.level) + '☆'.repeat(3 - t.level);
  $('sel-dmg').textContent = t.dmg;
  $('sel-range').textContent = t.range.toFixed(1);
  $('sel-rate').textContent = t.rate.toFixed(2) + '/s';
  $('sel-special').textContent = cfg.splash ? 'Splash ' + cfg.splash
    : cfg.slow ? 'Slow ' + Math.round(cfg.slow*100) + '%'
    : cfg.chain ? 'Chains ×' + cfg.chain : '—';
  $('sel-invested').textContent = t.invested + ' gold';
  const up = $('upgrade-btn');
  if (t.level >= 3){ up.textContent = '★ MAX LEVEL'; up.disabled = true; }
  else { const c = upgradeCost(t.type, t.level); up.textContent = '⬆ Upgrade — ' + c + ' gold'; up.disabled = S.gold < c; }
  $('sell-btn').textContent = 'Sell — +' + Math.floor(t.invested * 0.7) + ' gold';
}

// ---------------- Input ----------------
const raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
function screenToGround(clientX, clientY){
  _ndc.set((clientX / window.innerWidth) * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(_ndc, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  if (Math.abs(d.y) < 1e-6) return null;
  const t = -o.y / d.y;
  if (t < 0) return null;
  return { x: o.x + d.x * t, z: o.z + d.z * t };
}
function cellAt(clientX, clientY){
  const g = screenToGround(clientX, clientY);
  if (!g) return null;
  const { col, row } = worldToGrid(g.x, g.z);
  if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return null;
  return { col, row };
}
canvas.addEventListener('pointermove', (e) => {
  if (S.phase !== 'playing') return;
  const cell = cellAt(e.clientX, e.clientY);
  S.hoverCell = cell;
  if (!cell){ hoverMesh.visible = false; if (!S.selectedTower) hideRangeRing(); return; }
  const w = gridToWorld(cell.col, cell.row);
  const towerHere = towers.find(t => t.col === cell.col && t.row === cell.row);
  if (isPlotCell(cell.col, cell.row) && !towerHere){
    hoverMesh.visible = true;
    hoverMesh.position.set(w.x, 0.1, w.z);
    hoverMesh.material.color.setHex(S.gold >= TOWERS[S.selectedType].cost ? 0x7dff9a : 0xff4d4d);
    if (!S.selectedTower) showRangeRing(w.x, w.z, towerStats(S.selectedType, 1).range);
  } else {
    hoverMesh.visible = false;
    if (!S.selectedTower) hideRangeRing();
    else showRangeRing(S.selectedTower.x, S.selectedTower.z, S.selectedTower.range);
  }
});
canvas.addEventListener('click', (e) => {
  if (S.phase !== 'playing') return;
  const cell = cellAt(e.clientX, e.clientY);
  if (!cell){ selectTower(null); return; }
  const towerHere = towers.find(t => t.col === cell.col && t.row === cell.row);
  if (towerHere){ selectTower(towerHere); refreshShop(); return; }
  if (isPlotCell(cell.col, cell.row)){
    if (placeTower(cell.col, cell.row)) selectTower(null);
  } else {
    selectTower(null);
  }
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const k = e.key.toLowerCase();
  if (k >= '1' && k <= '5'){
    if (S.phase === 'playing'){ selectTowerType(TOWER_ORDER[Number(k) - 1]); }
    return;
  }
  if (k === ' '){
    e.preventDefault();
    if (S.phase === 'menu' || S.phase === 'won' || S.phase === 'lost') startGame();
    else if (S.phase === 'playing') startWave();
    return;
  }
  if (k === 'p'){ if (S.phase === 'playing' || S.phase === 'paused') togglePause(); return; }
  if (k === 'f'){ if (S.phase === 'playing') toggleSpeed(); return; }
  if (k === 'm'){ toggleMute(); return; }
  if (k === 'escape'){ selectTower(null); return; }
});

// Buttons
$('play-btn').addEventListener('click', startGame);
$('resume-btn').addEventListener('click', togglePause);
$('again-btn').addEventListener('click', startGame);
hud.startWave.addEventListener('click', startWave);
hud.speedBtn.addEventListener('click', toggleSpeed);
hud.pauseBtn.addEventListener('click', () => { if (S.phase === 'playing' || S.phase === 'paused') togglePause(); });
hud.muteBtn.addEventListener('click', toggleMute);
$('upgrade-btn').addEventListener('click', upgradeSelected);
$('sell-btn').addEventListener('click', sellSelected);

// ---------------- Main loop ----------------
let _lastT = performance.now();
let lastCountdownShown = -1;
const glowMat = S._pathGlows.length ? S._pathGlows[0].material : null;
if (glowMat) glowMat.transparent = true;

function animate(){
  requestAnimationFrame(animate);
  const now = performance.now();
  const realDt = (now - _lastT) / 1000;
  const rawDt = Math.min(realDt, 0.05);
  _lastT = now;
  const dt = rawDt * S.speed * (S.debugSpeed || 1);
  S.time += rawDt;

  // Ambient life (always animates, even on menu / pause)
  const pulse = 0.75 + Math.sin(S.time * 2.2) * 0.25;
  if (glowMat) glowMat.opacity = 0.55 + pulse * 0.4;
  if (S._crystalMesh){
    S._crystalMesh.rotation.y += rawDt * 0.8;
    const cs = 1 + Math.sin(S.time * 2) * 0.05;
    S._crystalMesh.scale.set(1.05 * cs, 1.7 * cs, 1.05 * cs);
  }
  crystalLight.intensity += (60 - crystalLight.intensity) * rawDt * 1.5;
  torchFlames.forEach((fl, i) => {
    const f = 1 + Math.sin(S.time * 11 + i * 2.4) * 0.18 + Math.sin(S.time * 23 + i) * 0.08;
    fl.scale.set(f, 1 + (f - 1) * 1.6, f);
  });
  torchLightA.intensity = 26 + Math.sin(S.time * 9) * 4;
  torchLightB.intensity = 26 + Math.sin(S.time * 7 + 2) * 4;
  updateEmbers(rawDt);

  if (S.phase === 'playing'){
    if (S.wavePhase === 'build'){
      S.countdown -= dt;
      const shown = Math.ceil(Math.max(0, S.countdown));
      if (shown !== lastCountdownShown){
        lastCountdownShown = shown;
        hud.countdown.textContent = 'Auto-starts in ' + shown + 's';
      }
      if (S.countdown <= 0) startWave();
    }
    updateSpawning(dt);
    updateEnemies(dt);
    updateTowers(dt);
    updateProjectiles(dt);
    updateParticles(dt);
    updateBolts(dt);
    endWaveCheck();
    // FPS EMA from the real (unclamped) frame time, so slow machines read honestly
    if (realDt > 0) S.fpsEMA += (1 / realDt - S.fpsEMA) * 0.05;
    hud.fps.textContent = Math.round(S.fpsEMA) + ' fps · ' + enemies.length + ' embers · ' + towers.length + ' towers';
  }

  renderer.render(scene, camera);
}

// ---------------- Test hooks (used by Playwright checks; harmless in play) ----------------
window.EMBERFALL = {
  S, towers, enemies, TOWERS, ENEMIES, waveComp,
  startGame, startWave,
  getState: () => ({ phase:S.phase, wavePhase:S.wavePhase, wave:S.wave, gold:S.gold, lives:S.lives,
    score:S.score, kills:S.kills, leaks:S.leaks, wavesCleared:S.wavesCleared, enemies:enemies.length,
    queued:S.spawnQueue.length, towers:towers.length, fps:Math.round(S.fpsEMA) }),
  plotScreen(col, row){
    const w = gridToWorld(col, row);
    _v1.set(w.x, 0.5, w.z).project(camera);
    return { x: (_v1.x + 1) / 2 * window.innerWidth, y: (-_v1.y + 1) / 2 * window.innerHeight };
  },
  placeAt(col, row, type){
    if (type) selectTowerType(type);
    return placeTower(col, row);
  },
};

// ---------------- Init ----------------
buildShop();
updateHUD();
selectTowerType('arrow');
animate();
$('loading').remove();
