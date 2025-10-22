console.log("main.js loaded!")
import * as tf from '@tensorflow/tfjs';
import cocoSsd from '@tensorflow-models/coco-ssd';

// ======= DOM =======
const video = document.getElementById('cam');
const wrap  = document.getElementById('wrap');
const canvas = document.getElementById('ovl');
const ctx = canvas.getContext('2d');
const hud = document.getElementById('hud');
const btnFrontBack = document.getElementById('frontBack');
const btnLowRes = document.getElementById('lowRes');

// ======= State =======
let useBack = true;
let force640 = true;

// ======= Helpers layout (untuk object-fit: cover) =======
function fitOverlayToVideo(){
  const vw = video.videoWidth || 640, vh = video.videoHeight || 480;
  const rw = wrap.clientWidth, rh = wrap.clientHeight;
  const scale = Math.max(rw / vw, rh / vh);
  const offX = (rw - vw * scale) / 2;
  const offY = (rh - vh * scale) / 2;
  canvas.width = rw;
  canvas.height = rh;
  return {vw, vh, rw, rh, scale, offX, offY};
}
function n2screen(pt, layout){
  // pt.x, pt.y normalized [0..1]
  const x = layout.offX + pt.x * layout.vw * layout.scale;
  const y = layout.offY + pt.y * layout.vh * layout.scale;
  return {x, y};
}

// ======= Setup camera stream =======
async function setupCam(){
  const constraints = {
    audio: false,
    video: {
      facingMode: useBack ? { ideal: 'environment' } : 'user',
      width:  force640 ? { ideal: 640 } : { ideal: 1280 },
      height: force640 ? { ideal: 480 } : { ideal: 720 }
    }
  };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  video.srcObject = stream;
  await video.play();
  hud.textContent = `Camera OK — ${useBack ? 'Back' : 'Front'} • ${force640 ? '640p' : '720p/1080p'} • show pinch/point`;
}

// ======= MediaPipe Hands =======
const hands = new Hands({
  locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
});
hands.setOptions({
  maxNumHands: 1,
  modelComplexity: 0,           // 0 cepat, 1 lebih akurat
  minDetectionConfidence: 0.7,
  minTrackingConfidence: 0.6
});

let layout = null;

// Gesture helpers (pakai koordinat normalisasi)
function dist(a,b){
  const dx = a.x-b.x, dy = a.y-b.y;
  return Math.hypot(dx,dy); // normalized distance
}
function gestureFromLandmarks(lm){
  // Landmark index: 0=wrist, 4=thumb_tip, 8=index_tip, 5=index_mcp
  const wrist = lm[0], thumb = lm[4], index = lm[8], index_mcp = lm[5];
  const pinch = dist(thumb, index) < 0.06;          // threshold ~6% lebar frame
  const poke  = (index.z < wrist.z - 0.1) &&        // jari telunjuk maju
                (dist(index, index_mcp) > 0.12);    // jari lurus (bukan mengepal)
  if (pinch) return 'pinch';
  if (poke)  return 'point';
  return 'open';
}

// Dispatch event agar gampang diintegrasi ke 3D scene
let lastGesture = 'open';
function sendGesture(gesture, detail){
  if (gesture !== lastGesture){
    lastGesture = gesture;
    const ev = new CustomEvent('hand-gesture', { detail: { type: gesture, ...detail }});
    window.dispatchEvent(ev);
  }
}

// Draw overlay
function drawHand(lm){
  ctx.clearRect(0,0,canvas.width,canvas.height);
  const L = layout;

  // garis koneksi minimal (telunjuk & jempol)
  const chain = [0,5,6,7,8]; // wrist->index
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#00ff88';
  ctx.beginPath();
  let p = n2screen(lm[chain[0]], L);
  ctx.moveTo(p.x, p.y);
  for (let i=1;i<chain.length;i++){
    p = n2screen(lm[chain[i]], L);
    ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();

  // jempol
  ctx.beginPath();
  const a = n2screen(lm[2], L), b = n2screen(lm[3], L), c = n2screen(lm[4], L);
  ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y); ctx.lineTo(c.x,c.y);
  ctx.stroke();

  // titik landmarks
  ctx.fillStyle = '#00ff88';
  for (const pt of [lm[0],lm[4],lm[8]]){
    const q = n2screen(pt, L);
    ctx.beginPath(); ctx.arc(q.x, q.y, 6, 0, Math.PI*2); ctx.fill();
  }
}

// onResults dari MediaPipe
hands.onResults((res)=>{
    console.log("Hands result:", res);
  if (!layout) layout = fitOverlayToVideo();

  if (res.multiHandLandmarks && res.multiHandLandmarks.length){
    const lm = res.multiHandLandmarks[0];
    drawHand(lm);

    const g = gestureFromLandmarks(lm);
    sendGesture(g, { time: performance.now() });
    hud.textContent = `Gesture: ${g} • ${useBack?'Back':'Front'} • ${force640?'640p':'Hi'}`;
  } else {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    sendGesture('open', { time: performance.now() });
    hud.textContent = `No hand • ${useBack?'Back':'Front'} • ${force640?'640p':'Hi'}`;
  }
});

// Kamera loop → kirim frame ke MediaPipe
async function start(){
  await setupCam();
  layout = fitOverlayToVideo();

  // Gunakan util Camera dari MediaPipe (mengatur RAF)
  const cam = new Camera(video, {
    onFrame: async () => {
      await hands.send({ image: video });
    },
    width:  force640 ? 640 : 1280,
    height: force640 ? 480 : 720
  });
  cam.start();

  addEventListener('resize', ()=> { layout = fitOverlayToVideo(); });
}

// UI buttons
btnFrontBack.addEventListener('click', async ()=>{
  useBack = !useBack;
  await setupCam();
  layout = fitOverlayToVideo();
});
btnLowRes.addEventListener('click', async ()=>{
  force640 = !force640;
  await setupCam();
  layout = fitOverlayToVideo();
});

// Example: listen gesture -> log (nanti bisa trigger 3D scene)
window.addEventListener('hand-gesture', e=>{
  // e.detail.type: 'pinch' | 'point' | 'open'
  // console.log('GESTURE', e.detail.type);
});

start().catch(err=>{
  console.error(err);
  hud.textContent = 'Error. Pastikan izin kamera OK (HTTPS di HP).';
});