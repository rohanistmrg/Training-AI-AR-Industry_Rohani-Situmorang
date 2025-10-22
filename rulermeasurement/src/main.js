import * as THREE from 'three';
import { ARButton } from 'three/examples/jsm/webxr/ARButton.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// ===== State & Refs =====
let camera, scene, renderer;
let reticle, controller;
let hitTestSource = null, hitTestSourceRequested = false;
let supportsAR = false;

const points = [];           // THREE.Vector3 world positions
const markers = [];          // sphere meshes
const segments = [];         // { line:THREE.Line, label:THREE.Sprite, a:Vector3, b:Vector3, length:number }
let previewLine = null;      // line from last point to reticle
let previewLabel = null;     // distance label for preview
let totalLength = 0;

// UI
const el = {
  hint: document.getElementById('hint'),
  status: document.getElementById('status'),
  dist: document.getElementById('dist'),
  total: document.getElementById('total'),
  chain: document.getElementById('chain'),
  undo: document.getElementById('btn-undo'),
  reset: document.getElementById('btn-reset')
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
  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 50);

  // lights
  scene.add(new THREE.HemisphereLight(0xffffff, 0x222222, 1));
  const d = new THREE.DirectionalLight(0xffffff, 0.8); d.position.set(1,2,1); scene.add(d);

  // reticle
  reticle = new THREE.Mesh(
    new THREE.RingGeometry(0.04, 0.06, 32).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({ color:0xffffff, transparent:true, opacity:0.9 })
  );
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  scene.add(reticle);

  // controller (tap)
  controller = renderer.xr.getController(0);
  controller.addEventListener('select', onSelect);
  scene.add(controller);

  // try AR button
  try{
    const btn = ARButton.createButton(renderer, {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: document.body }
    });
    document.body.appendChild(btn);
    supportsAR = true;
    el.status.textContent = '🔍 Arahkan ke permukaan, tap untuk set titik';
  }catch(e){
    supportsAR = false;
  }

  if (!supportsAR){
    // fallback viewer dengan OrbitControls
    fallbackViewerSetup();
  }

  setupUI();
  window.addEventListener('resize', onResize);
  renderer.setAnimationLoop(render);
}

function onResize(){
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function fallbackViewerSetup(){
  el.hint.textContent = 'Mode fallback: klik kiri = set titik. Drag = orbit, scroll = zoom';
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  camera.position.set(1.1, 0.6, 1.2);

  const grid = new THREE.GridHelper(6, 12, 0x444444, 0x222222); grid.position.y = 0; scene.add(grid);

  // raycaster klik
  const raycaster = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0,1,0), 0); // ground y=0

  renderer.domElement.addEventListener('pointerdown', (e)=>{
    // hanya klik kiri
    if (e.button !== 0) return;
    const ndc = new THREE.Vector2(
      (e.clientX / renderer.domElement.clientWidth) * 2 - 1,
      -(e.clientY / renderer.domElement.clientHeight) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const p = new THREE.Vector3();
    raycaster.ray.intersectPlane(plane, p);
    if (p) placePoint(p);
  });

  // perbarui preview ke posisi cursor (opsional)
  renderer.domElement.addEventListener('pointermove', (e)=>{
    if (points.length===0) return;
    const ndc = new THREE.Vector2(
      (e.clientX / renderer.domElement.clientWidth) * 2 - 1,
      -(e.clientY / renderer.domElement.clientHeight) * 2 + 1
    );
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, camera);
    const p = new THREE.Vector3();
    ray.ray.intersectPlane(plane, p);
    updatePreview(points[points.length-1], p);
  });
}

function onSelect(){
  if (!reticle.visible) return; // pastikan ada hit
  const p = new THREE.Vector3().setFromMatrixPosition(reticle.matrix);
  placePoint(p);
}

function placePoint(p){
  // buat marker sphere
  const mark = new THREE.Mesh(
    new THREE.SphereGeometry(0.01, 16, 16),
    new THREE.MeshStandardMaterial({ color:0x00d1ff, emissive:0x003344 })
  );
  mark.position.copy(p);
  scene.add(mark);
  markers.push(mark);
  points.push(p.clone());

  if (points.length >= 2){
    const a = points[points.length-2], b = points[points.length-1];
    addSegment(a, b);
    if (!el.chain.checked){
      // single measurement mode: reset state agar tap berikutnya mulai baru
      const last = points[points.length-1];
      clearAll(false); // hapus semua kecuali last point sebagai A baru
      placePoint(last); // pasang ulang sebagai titik A untuk session berikutnya
    }
  }
}

function addSegment(a, b){
  const geom = new THREE.BufferGeometry().setFromPoints([a, b]);
  const mat = new THREE.LineBasicMaterial({ color:0xffffff, transparent:true, opacity:0.95, depthWrite:false });
  const line = new THREE.Line(geom, mat);
  scene.add(line);

  const length = a.distanceTo(b);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const label = makeLabelSprite(formatMeters(length));
  label.position.copy(mid).add(new THREE.Vector3(0, 0.03, 0));
  scene.add(label);

  segments.push({ line, label, a:a.clone(), b:b.clone(), length });
  totalLength += length;
  updateUI(length, totalLength);

  // bersihkan preview
  if (previewLine){ scene.remove(previewLine); previewLine.geometry.dispose(); previewLine = null; }
  if (previewLabel){ scene.remove(previewLabel); previewLabel.material.map.dispose(); previewLabel.material.dispose(); previewLabel = null; }
}

function updatePreview(a, current){
  // garis preview a -> current
  if (!previewLine){
    const g = new THREE.BufferGeometry().setFromPoints([a, current]);
    const m = new THREE.LineDashedMaterial({ color:0xffffff, transparent:true, opacity:0.7, dashSize:0.02, gapSize:0.01, depthWrite:false });
    previewLine = new THREE.Line(g, m);
    previewLine.computeLineDistances();
    scene.add(previewLine);
  } else {
    previewLine.geometry.setFromPoints([a, current]);
    previewLine.computeLineDistances();
  }

  const len = a.distanceTo(current);
  if (!previewLabel){
    previewLabel = makeLabelSprite(formatMeters(len));
    previewLabel.position.copy(a.clone().add(current).multiplyScalar(0.5)).add(new THREE.Vector3(0,0.03,0));
    scene.add(previewLabel);
  } else {
    updateLabelSprite(previewLabel, formatMeters(len));
    previewLabel.position.copy(a.clone().add(current).multiplyScalar(0.5)).add(new THREE.Vector3(0,0.03,0));
  }
  updateUI(len, totalLength);
}

function updateUI(lastLen, tot){
  el.dist.textContent = `${formatMetersNum(lastLen)} m (${Math.round(lastLen*100)} cm)`;
  el.total.textContent = `${formatMetersNum(tot)} m`;
}

function formatMetersNum(v){ return (v||0).toFixed(2); }
function formatMeters(v){ return `${formatMetersNum(v)} m`; }

// ===== Label Sprite Helpers =====
function makeLabelSprite(text){
  const tex = makeLabelTexture(text);
  const mat = new THREE.SpriteMaterial({ map: tex, depthWrite:false, transparent:true });
  const sprite = new THREE.Sprite(mat);
  const scale = 0.22; // ukuran label di dunia
  sprite.scale.set(scale, scale*0.45, 1);
  return sprite;
}

function updateLabelSprite(sprite, text){
  const old = sprite.material.map;
  sprite.material.map = makeLabelTexture(text);
  sprite.material.needsUpdate = true;
  if (old){ old.dispose(); }
}

function makeLabelTexture(text){
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 200;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  // bg rounded
  roundRect(ctx, 10, 10, canvas.width-20, canvas.height-20, 24);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fill();
  // text
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 64px system-ui, Arial';
  const tw = ctx.measureText(text).width;
  ctx.fillText(text, (canvas.width - tw)/2, 120);
  return new THREE.CanvasTexture(canvas);
}

function roundRect(ctx, x, y, w, h, r){
  ctx.beginPath();
  ctx.moveTo(x+r, y);
  ctx.arcTo(x+w, y, x+w, y+h, r);
  ctx.arcTo(x+w, y+h, x, y+h, r);
  ctx.arcTo(x, y+h, x, y, r);
  ctx.arcTo(x, y, x+w, y, r);
  ctx.closePath();
}

// ===== UI Buttons =====
function setupUI(){
  el.undo.addEventListener('click', undoLastSegment);
  el.reset.addEventListener('click', ()=> clearAll(true));
}

function undoLastSegment(){
  if (segments.length===0) return;
  const s = segments.pop();
  scene.remove(s.line); s.line.geometry.dispose(); s.line.material.dispose();
  scene.remove(s.label); s.label.material.map.dispose(); s.label.material.dispose();
  totalLength -= s.length;
  // remove last marker too
  const m = markers.pop(); scene.remove(m); m.geometry.dispose(); m.material.dispose();
  points.pop();
  updateUI(segments[segments.length-1]?.length||0, totalLength);
}

function clearAll(clearAllPoints=true){
  // lines & labels
  for (const s of segments){
    scene.remove(s.line); s.line.geometry.dispose(); s.line.material.dispose();
    scene.remove(s.label); s.label.material.map.dispose(); s.label.material.dispose();
  }
  segments.length = 0; totalLength = 0;

  // markers
  for (const m of markers){ scene.remove(m); m.geometry.dispose(); m.material.dispose(); }
  markers.length = 0;

  // points
  if (clearAllPoints) points.length = 0; else points.splice(0, points.length-1); // sisakan A

  // preview
  if (previewLine){ scene.remove(previewLine); previewLine.geometry.dispose(); previewLine = null; }
  if (previewLabel){ scene.remove(previewLabel); previewLabel.material.map.dispose(); previewLabel.material.dispose(); previewLabel = null; }

  updateUI(0,0);
}

// ===== Render Loop =====
function render(timestamp, frame){
  if (supportsAR && frame){
    const refSpace = renderer.xr.getReferenceSpace();
    const session = renderer.xr.getSession();

    if (!hitTestSourceRequested){
      session.requestReferenceSpace('viewer').then(viewerSpace =>
        session.requestHitTestSource({ space: viewerSpace }).then(source => hitTestSource = source)
      );
      session.addEventListener('end', ()=>{ hitTestSourceRequested=false; hitTestSource=null; });
      hitTestSourceRequested = true;
    }

    if (hitTestSource){
      const hits = frame.getHitTestResults(hitTestSource);
      if (hits.length){
        const hit = hits[0];
        const pose = hit.getPose(refSpace);
        reticle.visible = true; reticle.matrix.fromArray(pose.transform.matrix);

        if (points.length>=1){
          const a = points[points.length-1];
          const b = new THREE.Vector3().setFromMatrixPosition(reticle.matrix);
          updatePreview(a, b);
        }
        el.status.textContent = '✅ Permukaan terdeteksi';
      } else {
        reticle.visible = false;
        el.status.textContent = '🔍 Cari permukaan...';
      }
    }
  }

  renderer.render(scene, camera);
}