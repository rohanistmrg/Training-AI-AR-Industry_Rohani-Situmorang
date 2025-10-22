import * as THREE from 'three';
import { ARButton } from 'three/examples/jsm/webxr/ARButton.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// ===== Konfigurasi =====
const MODEL_URL = '/models/machine.glb'; // ganti sesuai GLB; jika tak ada → fallback box
const MODEL_SCALE = 0.6;                 // skala awal model

// Ambang batas (contoh)
const THRESH = {
  rpm:   { min: 0,    max: 3000, warn: 2400, danger: 2800 },
  temp:  { min: 0,    max: 100,  warn: 75,   danger: 85   },
  press: { min: 0,    max: 12,   warn: 10,   danger: 11   },
  vib:   { min: 0,    max: 10,   warn: 6,    danger: 8    },
};

let camera, scene, renderer;
let controller, reticle;
let hitTestSource = null, hitTestSourceRequested = false;

let anchorGroup;        // mesin + dashboard
let machineModel;       // GLB/placeholder
let dashboard;          // THREE.Group berisi plane + sprite indikator
let panelSprite;        // plane bertexture canvas
let panelTex;           // CanvasTexture
let panelCanvas, ctx;   // canvas & ctx

let allowReposition = false;
let simTimer = null;    // interval data
let simHz = 5;          // default Hz
let heightOffset = 0.35;// meter di atas mesin
let billboard = true;

// data + history
const data = { rpm: 1200, temp: 48, press: 6.5, vib: 3.2 };
const enabled = { rpm:true, temp:true, press:true, vib:true };
const history = {
  rpm: new Array(120).fill(0),
  temp:new Array(120).fill(0),
  press:new Array(120).fill(0),
  vib: new Array(120).fill(0),
};

// UI refs
const ui = {
  track: document.getElementById('track'),
  overall: document.getElementById('overall'),
  rate: document.getElementById('rate'), rateVal: document.getElementById('rateVal'),
  height: document.getElementById('height'), heightVal: document.getElementById('heightVal'),
  billboard: document.getElementById('billboard'),
  mrpm: document.getElementById('m-rpm'), mtemp: document.getElementById('m-temp'), mpress: document.getElementById('m-press'), mvib: document.getElementById('m-vib'),
  startStop: document.getElementById('startStop'),
  reposition: document.getElementById('reposition'),
  reset: document.getElementById('reset')
};

init();

function init(){
  const container = document.getElementById('app');

  renderer = new THREE.WebGLRenderer({ antialias:true, alpha:true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 40);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.0));
  const dir = new THREE.DirectionalLight(0xffffff, 0.8); dir.position.set(1,2,1); scene.add(dir);

  reticle = new THREE.Mesh(
    new THREE.RingGeometry(0.08, 0.1, 32).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0.9, transparent: true })
  );
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  scene.add(reticle);

  controller = renderer.xr.getController(0);
  controller.addEventListener('select', onSelect);
  scene.add(controller);

  anchorGroup = new THREE.Group();
  scene.add(anchorGroup);

  const button = ARButton.createButton(renderer, {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['dom-overlay'],
    domOverlay: { root: document.body }
  });
  document.body.appendChild(button);

  setupUI();
  window.addEventListener('resize', onResize);
  renderer.setAnimationLoop(render);
}

function onResize(){
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

async function onSelect(){
  if (!reticle.visible) return;
  if (allowReposition){
    anchorGroup.position.setFromMatrixPosition(reticle.matrix);
    positionDashboard();
    allowReposition = false;
    return;
  }

  anchorGroup.position.setFromMatrixPosition(reticle.matrix);

  if (!machineModel){
    machineModel = await loadOrCreateModel();
    anchorGroup.add(machineModel);
  }
  if (!dashboard){
    createDashboard();
  }
  positionDashboard();
  startSim();
}

async function loadOrCreateModel(){
  if (MODEL_URL){
    try{
      const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
      const obj = gltf.scene || gltf.scenes?.[0] || gltf;
      obj.traverse(n => { if (n.isMesh){ n.castShadow = true; n.receiveShadow = true; } });
      obj.scale.setScalar(MODEL_SCALE);
      return obj;
    }catch(e){ console.warn('Gagal load GLB, pakai placeholder box.', e); }
  }
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.25, 0.18, 0.25),
    new THREE.MeshStandardMaterial({ color: 0x64748b, roughness:0.7 })
  );
  box.position.y = 0.09;
  return box;
}

function createDashboard(){
  dashboard = new THREE.Group();

  // Canvas panel
  panelCanvas = document.createElement('canvas');
  panelCanvas.width = 1024; panelCanvas.height = 512;
  ctx = panelCanvas.getContext('2d');
  panelTex = new THREE.CanvasTexture(panelCanvas);
  panelTex.anisotropy = 2; panelTex.needsUpdate = true;

  const mat = new THREE.MeshBasicMaterial({ map: panelTex, transparent:true, depthWrite:false });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.3), mat);
  plane.name = 'Panel';
  panelSprite = plane;
  dashboard.add(panelSprite);

  // Lampu status kecil di atas panel
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.012, 16, 16), new THREE.MeshBasicMaterial({ color:0x00ff99 }));
  led.position.set(-0.32, 0.18, 0.01);
  led.name = 'LED';
  dashboard.add(led);

  anchorGroup.add(dashboard);
}

function positionDashboard(){
  if (!dashboard) return;
  // tempatkan di atas mesin
  const box = new THREE.Box3().setFromObject(machineModel || anchorGroup);
  const size = new THREE.Vector3(); box.getSize(size);
  const topY = box.max.y;
  dashboard.position.set(0, topY + heightOffset, 0);
}

function startSim(){
  stopSim();
  simTimer = setInterval(()=>{
    // generate target + noise
    data.rpm  = smooth(data.rpm,  rand(900, 2600) + n(0, 120), 0.12);
    data.temp = smooth(data.temp, rand(40, 85)   + n(0, 1.2),  0.1);
    data.press= smooth(data.press,rand(5, 10.5)  + n(0, 0.15), 0.12);
    data.vib  = smooth(data.vib,  rand(2, 8)     + n(0, 0.3),  0.12);

    // clamp
    data.rpm   = clamp(data.rpm, THRESH.rpm.min,   THRESH.rpm.max);
    data.temp  = clamp(data.temp,THRESH.temp.min,  THRESH.temp.max);
    data.press = clamp(data.press,THRESH.press.min,THRESH.press.max);
    data.vib   = clamp(data.vib, THRESH.vib.min,   THRESH.vib.max);

    // update history
    pushHist('rpm', data.rpm);
    pushHist('temp', data.temp);
    pushHist('press',data.press);
    pushHist('vib', data.vib);

    // redraw panel
    drawPanel();
  }, 1000/Math.max(1, simHz));
}

function stopSim(){ if (simTimer){ clearInterval(simTimer); simTimer = null; } }

function pushHist(k, v){ const a = history[k]; a.push(v); if (a.length>120) a.shift(); }

function drawPanel(){
  if (!ctx) return;
  const W = panelCanvas.width, H = panelCanvas.height;
  ctx.clearRect(0,0,W,H);

  // background & frame
  ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(0,0,W,H);
  const overall = getOverallStatus();
  const col = overall==='DANGER'?'#ef4444':overall==='WARN'?'#f59e0b':'#10b981';
  ctx.strokeStyle = col; ctx.lineWidth = 6; ctx.strokeRect(8,8,W-16,H-16);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 40px system-ui, Arial';
  ctx.fillText('IoT Dashboard', 36, 62);

  ctx.font = 'bold 32px system-ui, Arial';
  ctx.fillStyle = col;
  ctx.fillText(`Status: ${overall}`, W-360, 62);

  // layout
  let y = 120; const lineH = 88; const barW = 460; const barH = 26; const xLabel = 36; const xBar = 260;

  if (enabled.rpm){ drawBar('RPM', data.rpm, THRESH.rpm, xLabel, y, xBar, barW, barH, '#93c5fd'); drawSpark('rpm', xBar+barW+30, y-40, 230, 70, '#93c5fd'); y+=lineH; }
  if (enabled.temp){ drawBar('Temp (°C)', data.temp, THRESH.temp, xLabel, y, xBar, barW, barH, '#fda4af'); drawSpark('temp',xBar+barW+30, y-40, 230, 70, '#fda4af'); y+=lineH; }
  if (enabled.press){drawBar('Tekanan (bar)', data.press, THRESH.press, xLabel, y, xBar, barW, barH, '#fde68a'); drawSpark('press',xBar+barW+30,y-40,230,70,'#fde68a'); y+=lineH; }
  if (enabled.vib){ drawBar('Vibrasi (mm/s)', data.vib, THRESH.vib, xLabel, y, xBar, barW, barH, '#86efac'); drawSpark('vib',  xBar+barW+30, y-40, 230, 70, '#86efac'); y+=lineH; }

  panelTex.needsUpdate = true;

  // led color
  const led = dashboard.getObjectByName('LED');
  if (led) led.material.color.set(overall==='DANGER'?0xef4444:overall==='WARN'?0xf59e0b:0x10b981);

  // update UI chip
  ui.overall.textContent = `Status: ${overall}`;
}

function drawBar(label, value, thr, xLabel, y, xBar, w, h, color){
  const pct = (value - thr.min) / (thr.max - thr.min);
  ctx.fillStyle = '#ffffff'; ctx.font = 'bold 30px system-ui, Arial';
  ctx.fillText(label, xLabel, y);

  // track
  ctx.fillStyle = 'rgba(255,255,255,0.12)'; roundRect(xBar, y-22, w, h, 12, true);
  // fill
  const fillW = Math.max(0, Math.min(w, w*pct));
  ctx.fillStyle = color; roundRect(xBar, y-22, fillW, h, 12, true);

  // markers warn/danger
  const warnX = xBar + w * ((thr.warn - thr.min)/(thr.max - thr.min));
  const dangX = xBar + w * ((thr.danger - thr.min)/(thr.max - thr.min));
  ctx.fillStyle = '#f59e0b'; ctx.fillRect(warnX-2, y-26, 4, h+8);
  ctx.fillStyle = '#ef4444'; ctx.fillRect(dangX-2, y-26, 4, h+8);

  // value text
  ctx.fillStyle = '#e5e7eb'; ctx.font = 'bold 28px system-ui, Arial';
  const txt = `${value.toFixed(1)} / ${thr.max}`;
  ctx.fillText(txt, xBar + w + 20, y);
}

function drawSpark(key, x, y, w, h, color){
  const arr = history[key];
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.beginPath();
  const min = THRESH[key].min, max = THRESH[key].max;
  for (let i=0;i<arr.length;i++){
    const t = i/(arr.length-1);
    const vx = x + t*w;
    const vy = y + h - ((arr[i]-min)/(max-min))*h;
    if (i===0) ctx.moveTo(vx,vy); else ctx.lineTo(vx,vy);
  }
  ctx.stroke();
  ctx.restore();
}

function roundRect(x,y,w,h,r,fill){
  ctx.beginPath();
  ctx.moveTo(x+r,y);
  ctx.arcTo(x+w,y,x+w,y+h,r);
  ctx.arcTo(x+w,y+h,x,y+h,r);
  ctx.arcTo(x,y+h,x,y,r);
  ctx.arcTo(x,y,x+w,y,r);
  if (fill) ctx.fill(); else ctx.stroke();
}

function getOverallStatus(){
  let danger=false, warn=false;
  if (enabled.rpm){ if (data.rpm>=THRESH.rpm.danger) danger=true; else if (data.rpm>=THRESH.rpm.warn) warn=true; }
  if (enabled.temp){ if (data.temp>=THRESH.temp.danger) danger=true; else if (data.temp>=THRESH.temp.warn) warn=true; }
  if (enabled.press){ if (data.press>=THRESH.press.danger) danger=true; else if (data.press>=THRESH.press.warn) warn=true; }
  if (enabled.vib){ if (data.vib>=THRESH.vib.danger) danger=true; else if (data.vib>=THRESH.vib.warn) warn=true; }
  return danger?'DANGER':(warn?'WARN':'OK');
}

// ===== Helpers =====
const clamp = (v,min,max)=>Math.max(min,Math.min(max,v));
const rand  = (a,b)=>a + Math.random()*(b-a);
const n     = (m,s)=>m + (Math.random()*2-1)*s;
const smooth= (cur,tgt,k)=>cur + (tgt-cur)*k;

// ===== UI & Controls =====
function setupUI(){
  ui.rate.addEventListener('input', ()=>{ simHz = parseInt(ui.rate.value,10); ui.rateVal.textContent = `${simHz} Hz`; if (simTimer) startSim(); });
  ui.height.addEventListener('input', ()=>{ heightOffset = parseFloat(ui.height.value); ui.heightVal.textContent = `${heightOffset.toFixed(2)} m`; positionDashboard(); });
  ui.billboard.addEventListener('change', ()=>{ billboard = ui.billboard.checked; });
  ui.mrpm.addEventListener('change', ()=>{ enabled.rpm = ui.mrpm.checked; drawPanel(); });
  ui.mtemp.addEventListener('change', ()=>{ enabled.temp = ui.mtemp.checked; drawPanel(); });
  ui.mpress.addEventListener('change', ()=>{ enabled.press= ui.mpress.checked; drawPanel(); });
  ui.mvib.addEventListener('change', ()=>{ enabled.vib = ui.mvib.checked; drawPanel(); });
  ui.startStop.addEventListener('click', ()=>{ if (simTimer){ stopSim(); ui.startStop.textContent='Start'; } else { startSim(); ui.startStop.textContent='Stop'; } });
  ui.reposition.addEventListener('click', ()=>{ allowReposition = true; });
  ui.reset.addEventListener('click', ()=> resetAll());
  ui.rateVal.textContent = `${simHz} Hz`;
  ui.heightVal.textContent = `${heightOffset.toFixed(2)} m`;
}

function resetAll(){
  stopSim();
  if (dashboard){
    dashboard.traverse(n=>{ if (n.isMesh){ n.geometry?.dispose?.(); if (n.material?.map?.image) n.material.map.dispose(); n.material?.dispose?.(); } });
    anchorGroup.remove(dashboard); dashboard = null; panelSprite = null; panelTex = null; panelCanvas = null; ctx = null;
  }
  if (machineModel){
    machineModel.traverse(n=>{ if (n.isMesh){ n.geometry?.dispose?.(); if (Array.isArray(n.material)) n.material.forEach(m=>m.dispose()); else n.material?.dispose?.(); } });
    anchorGroup.remove(machineModel); machineModel = null;
  }
  // reset history
  for (const k of Object.keys(history)) history[k] = new Array(120).fill(0);
  // reset UI button
  ui.startStop.textContent = 'Stop';
}

// ===== Render Loop =====
function render(timestamp, frame){
  if (frame){
    const refSpace = renderer.xr.getReferenceSpace();
    const session = renderer.xr.getSession();

    if (!hitTestSourceRequested){
      session.requestReferenceSpace('viewer').then(viewerSpace => {
        session.requestHitTestSource({ space: viewerSpace }).then(source => { hitTestSource = source; });
      });
      session.addEventListener('end', ()=>{ hitTestSourceRequested=false; hitTestSource=null; });
      hitTestSourceRequested = true;
    }

    if (hitTestSource){
      const hits = frame.getHitTestResults(hitTestSource);
      if (hits.length){
        const hit = hits[0];
        const pose = hit.getPose(refSpace);
        reticle.visible = true; reticle.matrix.fromArray(pose.transform.matrix);
        ui.track.textContent = '✅ Permukaan terdeteksi';
      } else {
        reticle.visible = false; ui.track.textContent = '🔍 Cari permukaan...';
      }
    }
  }

  // billboard
  if (dashboard && billboard){ dashboard.quaternion.copy(camera.quaternion); }

  renderer.render(scene, camera);
}