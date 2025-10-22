import * as THREE from 'three';
import { ARButton } from 'three/examples/jsm/webxr/ARButton.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// ===== Konfigurasi =====
const MODEL_URL = '/models/sample.glb'; // ganti dengan nama file kamu di public/models atau set null untuk pakai box
const MODEL_SCALE = 0.6;               // skala awal model

let camera, scene, renderer;
let controller;
let reticle;
let hitTestSource = null;
let hitTestSourceRequested = false;

// Model yang terakhir ditempatkan & sedang aktif untuk gesture
let activeModel = null;

// ===== Inisialisasi =====
init();

function init() {
  const container = document.getElementById('app');

  // Renderer
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  container.appendChild(renderer.domElement);

  // Scene & Camera
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 40);

  // Lighting
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.0));
  const dir = new THREE.DirectionalLight(0xffffff, 0.7);
  dir.position.set(1, 2, 1);
  scene.add(dir);

  // Reticle (penanda permukaan)
  reticle = new THREE.Mesh(
    new THREE.RingGeometry(0.08, 0.1, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0.9, transparent: true })
  );
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  scene.add(reticle);

  // Controller: tap to place
  controller = renderer.xr.getController(0);
  controller.addEventListener('select', onSelect);
  scene.add(controller);

  // AR Button
  const button = ARButton.createButton(renderer, {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['dom-overlay'],
    domOverlay: { root: document.body }
  });
  document.body.appendChild(button);

  // Gesture handlers (touch)
  setupGestureControls(renderer.domElement);

  // Resize
  window.addEventListener('resize', onWindowResize);

  // Loop
  renderer.setAnimationLoop(render);
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

async function onSelect() {
  if (!reticle.visible) return;

  // Tempatkan model di posisi reticle
  const model = await loadOrCreateModel();
  model.position.setFromMatrixPosition(reticle.matrix);
  // Rotasi mengikuti orientasi reticle di Y saja (opsional)
  const euler = new THREE.Euler().setFromRotationMatrix(reticle.matrix, 'YXZ');
  model.rotation.y = euler.y;

  scene.add(model);
  activeModel = model; // set aktif untuk gesture
}

async function loadOrCreateModel() {
  // Coba load GLB kalau tersedia
  if (MODEL_URL) {
    try {
      const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
      const obj = gltf.scene;
      obj.traverse(n => {
        if (n.isMesh) {
          n.castShadow = true; n.receiveShadow = true;
        }
      });
      obj.scale.setScalar(MODEL_SCALE);
      return obj;
    } catch (e) {
      console.warn('Gagal load model, pakai placeholder box.', e);
    }
  }

  // Placeholder box
  const geom = new THREE.BoxGeometry(0.2, 0.2, 0.2);
  const mat = new THREE.MeshStandardMaterial({ color: 0x2ecc71, roughness: 0.7, metalness: 0.0 });
  const box = new THREE.Mesh(geom, mat);
  box.castShadow = true; box.receiveShadow = true;
  return box;
}

function render(timestamp, frame) {
  if (frame) {
    const referenceSpace = renderer.xr.getReferenceSpace();
    const session = renderer.xr.getSession();

    if (!hitTestSourceRequested) {
      session.requestReferenceSpace('viewer').then((viewerSpace) => {
        session.requestHitTestSource({ space: viewerSpace }).then((source) => {
          hitTestSource = source;
        });
      });
      session.addEventListener('end', () => {
        hitTestSourceRequested = false;
        hitTestSource = null;
      });
      hitTestSourceRequested = true;
    }

    if (hitTestSource) {
      const hitTestResults = frame.getHitTestResults(hitTestSource);
      if (hitTestResults.length) {
        const hit = hitTestResults[0];
        const pose = hit.getPose(referenceSpace);
        reticle.visible = true;
        reticle.matrix.fromArray(pose.transform.matrix);
      } else {
        reticle.visible = false;
      }
    }
  }

  renderer.render(scene, camera);
}

// ===================== Gesture Controls (two-finger rotate/scale) =====================
function setupGestureControls(canvas) {
  let prevTouches = [];
  let startDistance = 0;
  let startAngle = 0;
  let startScale = 1;
  let startRotationY = 0;

  canvas.addEventListener('touchstart', (e) => {
    if (!activeModel) return; // gesture hanya jika ada model aktif
    if (e.touches.length === 2) {
      prevTouches = copyTouches(e.touches);
      startDistance = distance(prevTouches[0], prevTouches[1]);
      startAngle = angle(prevTouches[0], prevTouches[1]);
      startScale = activeModel.scale.x; // diasumsikan uniform
      startRotationY = activeModel.rotation.y;
    }
  }, { passive: true });

  canvas.addEventListener('touchmove', (e) => {
    if (!activeModel) return;
    if (e.touches.length === 2) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const newDist = distance(t0, t1);
      const newAngle = angle(t0, t1);

      // Scale
      const scaleFactor = newDist / (startDistance || newDist);
      const nextScale = THREE.MathUtils.clamp(startScale * scaleFactor, 0.1, 3);
      activeModel.scale.setScalar(nextScale);

      // Rotate (delta angle pada sumbu Y)
      const deltaAngle = newAngle - startAngle;
      activeModel.rotation.y = startRotationY + deltaAngle;
    }
  }, { passive: true });

  canvas.addEventListener('touchend', () => {
    // reset jika perlu
  }, { passive: true });
}

function copyTouches(touches) {
  return [
    { clientX: touches[0].clientX, clientY: touches[0].clientY },
    { clientX: touches[1].clientX, clientY: touches[1].clientY }
  ];
}

function distance(a, b) {
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.hypot(dx, dy);
}

function angle(a, b) {
  return Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX);
}