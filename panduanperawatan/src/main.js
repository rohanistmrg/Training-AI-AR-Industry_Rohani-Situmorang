import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// ===== Konfigurasi =====
const MODEL_URL = '/models/assembly.glb'; // taruh GLB kamu di sini (opsional)
const USE_FALLBACK_IF_FAIL = true;       // jika true, otomatis pakai placeholder kalau GLB gagal

// Step definition: target by node name. Pastikan nama node GLB sesuai, atau gunakan fallback names.
const STEPS = [
  {
    title: 'Matikan mesin & aman-kan area',
    desc: 'Pastikan mesin dalam kondisi OFF dan area kerja aman.',
    targets: ['Base'],
    dimOthers: true,
    explode: [] // tidak ada animasi explode
  },
  {
    title: 'Lepaskan cover atas',
    desc: 'Buka cover untuk akses ke bagian dalam unit.',
    targets: ['Cover'],
    dimOthers: true,
    explode: [{ name: 'Cover', offset: new THREE.Vector3(0, 0.12, 0) }]
  },
  {
    title: 'Lepaskan baut pengikat',
    desc: 'Kendurkan baut-baut pengikat secara menyilang.',
    targets: ['Bolt1', 'Bolt2', 'Bolt3', 'Bolt4'],
    dimOthers: true,
    explode: [
      { name: 'Bolt1', offset: new THREE.Vector3(-0.08, 0.06, -0.08) },
      { name: 'Bolt2', offset: new THREE.Vector3( 0.08, 0.06, -0.08) },
      { name: 'Bolt3', offset: new THREE.Vector3(-0.08, 0.06,  0.08) },
      { name: 'Bolt4', offset: new THREE.Vector3( 0.08, 0.06,  0.08) }
    ]
  },
  {
    title: 'Keluarkan rotor/impeller',
    desc: 'Tarik rotor dengan hati-hati agar tidak merusak shaft.',
    targets: ['Rotor'],
    dimOthers: true,
    explode: [{ name: 'Rotor', offset: new THREE.Vector3(0.16, 0, 0) }]
  },
  {
    title: 'Selesai',
    desc: 'Perakitan selesai. Pastikan semua komponen tersusun rapi.',
    targets: ['Base','Cover','Bolt1','Bolt2','Bolt3','Bolt4','Rotor'],
    dimOthers: false,
    explode: []
  }
];

let renderer, scene, camera, controls;
let rootGroup;            // group utama dari GLB atau placeholder
let nameToNode = new Map();
let originalTransforms = new Map(); // simpan posisi awal untuk reset
let activeTargets = [];
let currentStep = 0;

// Animations (simple lerp)
const animations = []; // { object, from, to, start, duration }

init();

async function init() {
  // Renderer
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.getElementById('app').appendChild(renderer.domElement);

  // Scene & Camera
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0f14);
  camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 50);
  camera.position.set(0.8, 0.5, 1.2);

  // Lights
  scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.0));
  const dir = new THREE.DirectionalLight(0xffffff, 0.8); dir.position.set(1,2,1); scene.add(dir);

  // Grid
  const grid = new THREE.GridHelper(6, 12, 0x1e2a3a, 0x0f1722); grid.position.y = -0.001; scene.add(grid);

  // Controls
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  // Model
  rootGroup = new THREE.Group();
  scene.add(rootGroup);

  const loaded = await tryLoadModel(MODEL_URL);
  if (!loaded && USE_FALLBACK_IF_FAIL) buildFallbackModel();

  // Fit camera to object
  fitCameraToObject(rootGroup, camera, controls);

  // UI
  setupUI();

  window.addEventListener('resize', onResize);

  // Loop
  renderer.setAnimationLoop(loop);
}

function onResize(){
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

async function tryLoadModel(url){
  try{
    const gltf = await new GLTFLoader().loadAsync(url);
    const obj = gltf.scene || gltf.scenes?.[0] || gltf;
    rootGroup.add(obj);

    // Kumpulkan node by name
    obj.traverse(n => {
      if (n.isMesh || n.isGroup) {
        if (n.name) nameToNode.set(n.name, n);
        // simpan transform awal
        saveOriginalTransform(n);
        if (n.isMesh) {
          n.material = toStandardMaterial(n.material);
          n.material.transparent = true;
        }
      }
    });

    return true;
  }catch(e){
    console.warn('Gagal load GLB, menggunakan placeholder.', e);
    return false;
  }
}

function buildFallbackModel(){
  const g = new THREE.Group(); g.name = 'Assembly';

  // Base
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.08, 0.36),
    new THREE.MeshStandardMaterial({ color: 0x2b6cb0, metalness:0.1, roughness:0.7 })
  );
  base.name = 'Base';
  base.position.y = 0.04;
  g.add(base);

  // Cover
  const cover = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.06, 0.36),
    new THREE.MeshStandardMaterial({ color: 0x90cdf4, metalness:0.1, roughness:0.6 })
  );
  cover.name = 'Cover';
  cover.position.y = 0.1;
  g.add(cover);

  // Rotor (cylinder)
  const rotor = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, 0.28, 32),
    new THREE.MeshStandardMaterial({ color: 0xf6ad55, metalness:0.2, roughness:0.5 })
  );
  rotor.name = 'Rotor';
  rotor.rotation.z = Math.PI/2; // baring
  rotor.position.set(0.0, 0.1, 0);
  g.add(rotor);

  // Bolts
  const boltGeom = new THREE.CylinderGeometry(0.01, 0.01, 0.03, 20);
  const boltMat = new THREE.MeshStandardMaterial({ color: 0xa0aec0, metalness:0.6, roughness:0.4 });
  const bolts = [
    new THREE.Mesh(boltGeom, boltMat.clone()),
    new THREE.Mesh(boltGeom, boltMat.clone()),
    new THREE.Mesh(boltGeom, boltMat.clone()),
    new THREE.Mesh(boltGeom, boltMat.clone()),
  ];
  const positions = [
    [-0.22, 0.13, -0.16], [0.22, 0.13, -0.16], [-0.22, 0.13, 0.16], [0.22, 0.13, 0.16]
  ];
  bolts.forEach((b,i)=>{
    b.name = `Bolt${i+1}`;
    b.position.set(...positions[i]);
    g.add(b);
  })

  rootGroup.add(g);

  // Simpan mapping & original transforms
  g.traverse(n => {
    if (n.isMesh || n.isGroup) {
      if (n.name) nameToNode.set(n.name, n);
      saveOriginalTransform(n);
      if (n.isMesh) {
        n.material = toStandardMaterial(n.material);
        n.material.transparent = true;
      }
    }
  });
}

function toStandardMaterial(mat){
  // Pastikan material punya emissive agar bisa highlight
  if (mat && mat.isMeshStandardMaterial) return mat;
  const m = new THREE.MeshStandardMaterial({ color: (mat?.color ?? new THREE.Color(0xcccccc)) });
  return m;
}

function saveOriginalTransform(obj){
  originalTransforms.set(obj.uuid, {
    position: obj.position.clone(),
    quaternion: obj.quaternion.clone(),
    scale: obj.scale.clone()
  });
}

function restoreOriginalTransform(obj){
  const t = originalTransforms.get(obj.uuid);
  if (!t) return;
  obj.position.copy(t.position);
  obj.quaternion.copy(t.quaternion);
  obj.scale.copy(t.scale);
}

function fitCameraToObject(object3D, camera, controls){
  const box = new THREE.Box3().setFromObject(object3D);
  const size = new THREE.Vector3(); box.getSize(size);
  const center = new THREE.Vector3(); box.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  let dist = maxDim / (2 * Math.tan(fov/2));
  dist *= 1.4; // padding

  const dir = new THREE.Vector3(1, 0.6, 1).normalize();
  camera.position.copy(center.clone().add(dir.multiplyScalar(dist)));
  camera.near = dist/50; camera.far = dist*50; camera.updateProjectionMatrix();
  controls.target.copy(center);
}

// ==================== Step Logic ====================
function setupUI(){
  document.getElementById('btn-prev').addEventListener('click', ()=> setStep(currentStep-1));
  document.getElementById('btn-next').addEventListener('click', ()=> setStep(currentStep+1));
  document.getElementById('btn-reset').addEventListener('click', ()=> resetAll());
  setStep(0);
}

function resetAll(){
  // Restore semua transform & material
  rootGroup.traverse(n => {
    if (n.isMesh || n.isGroup) {
      restoreOriginalTransform(n);
      if (n.isMesh && n.material) {
        n.material.emissive?.setHex(0x000000);
        n.material.opacity = 1.0;
      }
    }
  });
  activeTargets = [];
  animations.length = 0;
  setStep(0);
}

function setStep(i){
  currentStep = THREE.MathUtils.clamp(i, 0, STEPS.length-1);
  const step = STEPS[currentStep];

  // Update UI text
  document.getElementById('step-title').textContent = `Step ${currentStep+1} — ${step.title}`;
  document.getElementById('step-desc').textContent = step.desc;
  document.getElementById('step-badge').textContent = `Target: ${step.targets.join(', ')}`;

  // Restore semua dulu
  rootGroup.traverse(n => {
    if (n.isMesh || n.isGroup){
      restoreOriginalTransform(n);
      if (n.isMesh){ n.material.opacity = step.dimOthers ? 0.25 : 1.0; }
    }
  });

  // Target nodes
  activeTargets = step.targets
    .map(name => nameToNode.get(name))
    .filter(Boolean);

  // Apply highlight + undim untuk targets
  for (const node of activeTargets){
    node.traverse(n => {
      if (n.isMesh){
        n.material.opacity = 1.0;
        n.material.emissive?.setHex(0xffcc33);
      }
    });
  }

  // Apply explode animations
  for (const ex of (step.explode || [])){
    const node = nameToNode.get(ex.name); if (!node) continue;
    const t = originalTransforms.get(node.uuid);
    if (!t) continue;
    const from = t.position.clone();
    const to = t.position.clone().add(ex.offset);
    animatePosition(node, from, to, 450);
  }
}

function animatePosition(object, from, to, duration=400){
  animations.push({ object, from: from.clone(), to: to.clone(), start: performance.now(), duration });
}

// Pulse highlight
function applyPulse(time){
  const s = 0.5 + 0.5*Math.sin(time*0.005);
  for (const node of activeTargets){
    node.traverse(n => {
      if (n.isMesh && n.material && n.material.emissive){
        // emissiveIntensity tidak selalu ada; kita modulate dengan emissive warna
        const base = new THREE.Color(0xffcc33);
        const dim = base.clone().multiplyScalar(0.4 + 0.6*s);
        n.material.emissive.set(dim);
      }
    });
  }
}

function updateAnimations(time){
  for (let i=animations.length-1; i>=0; i--){
    const a = animations[i];
    const t = (time - a.start)/a.duration;
    const k = t>=1 ? 1 : t;
    a.object.position.lerpVectors(a.from, a.to, k);
    if (t>=1) animations.splice(i,1);
  }
}

function loop(time){
  controls.update();
  updateAnimations(time);
  applyPulse(time);
  renderer.render(scene, camera);
}