import { flattenWalls } from './flatten.js?v=6';
import { createView } from './view.js?v=5';
import { parseSensor, angleAt, wrap360, binKey, toXYZ } from './geometry.js?v=5';
import { connectSpike, motorPosition } from './lego.js?v=4';

const $ = id => document.getElementById(id);
const say = text => { $('status').textContent = text; };
const room = (new URLSearchParams(location.search).get('room') || 'room1').replace(/[^\w-]/g, '');

// ---------- 3D view ----------
window.appStarted = true;
say('Ready. Tap Demo to test the view.');
const view = createView($('view'));
$('reset').onclick = view.reset;

const MAX_POINTS = 30000;      // newest points kept on screen and loaded from Firebase
const points = new Map();      // key -> {a,e,d,t}
// Every reading gets its own key, in time order, so nothing is overwritten
const session = Math.random().toString(36).slice(2, 6);
let seq = 0;
const newKey = () => `${Math.round(now()).toString(36)}-${session}-${(seq++).toString(36).padStart(6, '0')}`;
function addPoint(key, p) {
  points.set(key, p);
  if (points.size > MAX_POINTS) points.delete(points.keys().next().value);
  dirty = true;
}
let clearedAt = 0;             // this user's personal "clear" time
let dirty = false;

let flatten = false;
$('flat').onclick = () => {
  flatten = !flatten;
  $('flat').textContent = 'Flatten walls: ' + (flatten ? 'on' : 'off');
  dirty = true;
};

// redraw at most 4 times a second, and only when data changed
const drawn = new WeakMap();   // remember each point's position and colour
function drawable(p) {
  let item = drawn.get(p);
  if (!item) {
    const hue = Math.round(234 - 234 * (p.e + 30) / 60);       // colour = height
    item = { xyz: toXYZ(p), colour: `hsl(${hue} 90% 60%)` };
    drawn.set(p, item);
  }
  return item;
}
setInterval(() => {
  if (!dirty) return;
  dirty = false;
  let visible = [...points.values()].filter(p => p.d && p.t > clearedAt);
  if (flatten) visible = flattenWalls(visible).points;       // display only
  view.setPoints(visible.map(drawable));
}, 250);

// ---------- Firebase ----------
let fb = null, uid = null, offset = 0, isScanner = false;
const pending = {};
let count = 0;
const now = () => Date.now() + offset;

// Give up with a named step instead of waiting for ever
const within = (what, promise) => Promise.race([promise, new Promise((_, reject) =>
  setTimeout(() => reject(new Error(what + ' timed out')), 15000))]);
// Status messages from Firebase must not overwrite the demo or live readings
const note = text => { if (!demoTimer && !count) say(text); };

async function startFirebase() {
  let firebaseConfig;
  try { ({ firebaseConfig } = await import('./firebase-config.js')); }
  catch (e) { note('firebase-config.js problem: ' + e.message + '. Demo still works.'); return; }
  if (!firebaseConfig) { note('firebase-config.js needs "export const firebaseConfig". Demo still works.'); return; }
  if (firebaseConfig.apiKey === 'PASTE_ME') { note('Firebase not set up yet. Demo works.'); return; }
  if (!firebaseConfig.databaseURL) { note('databaseURL is missing from firebase-config.js. Demo still works.'); return; }
  note('Loading Firebase...');
  const base = 'https://www.gstatic.com/firebasejs/13.1.0/';
  const [{ initializeApp }, auth, db] = await within('Loading Firebase', Promise.all(
    ['app', 'auth', 'database'].map(m => import(`${base}firebase-${m}.js`))));
  note('Signing in...');
  const app = initializeApp(firebaseConfig);
  uid = (await within('Anonymous sign-in', auth.signInAnonymously(auth.getAuth(app)))).user.uid;
  const database = db.getDatabase(app);
  fb = { ...db, database };

  db.onValue(db.ref(database, '.info/serverTimeOffset'), s => { offset = s.val() || 0; });
  db.onValue(db.ref(database, `users/${uid}/rooms/${room}/clearedAt`),
    s => { clearedAt = s.val() || 0; dirty = true; });

  const pts = db.ref(database, `rooms/${room}/points`);
  const put = s => addPoint(s.key, s.val());
  const fail = e => say('Database read failed: ' + e.message);
  const recent = db.query(pts, db.orderByKey(), db.limitToLast(MAX_POINTS));
  db.onChildAdded(recent, put, fail);
  db.onChildChanged(recent, put, fail);
  db.onChildRemoved(recent, s => { points.delete(s.key); dirty = true; }, fail);
  note(`Viewing "${room}"`);
}
let demoTimer = null;
const ready = startFirebase().catch(e => note('Firebase error: ' + e.message + '. Demo still works.'));

// The first phone to connect to a room becomes its only allowed uploader
async function claimRoom() {
  if (!fb) return false;
  const ownerRef = fb.ref(fb.database, `rooms/${room}/owner`);
  const snap = await fb.get(ownerRef);
  if (!snap.exists()) await fb.set(ownerRef, uid);
  return !snap.exists() || snap.val() === uid;
}

// Upload in batches, twice a second
setInterval(() => {
  const keys = Object.keys(pending);
  if (!fb || !isScanner || !keys.length) return;
  const batch = {};
  for (const k of keys) { batch[k] = { ...pending[k], t: fb.serverTimestamp() }; delete pending[k]; }
  fb.update(fb.ref(fb.database, `rooms/${room}/points`), batch)
    .catch(e => say('Upload failed: ' + e.message));
}, 500);

// ---------- Bluetooth ----------
const UART = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
let buffer = '';

// Delay of a sensor reading compared with a hub angle. Tune if the two sweeps don't line up.
const SENSOR_LAG_MS = 100;
const angles = [];                 // recent hub angles

function onBytes(event) {
  buffer += new TextDecoder().decode(event.target.value);
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const line of lines) {
    const s = parseSensor(line);
    if (!s) continue;
    const deg = angleAt(angles, performance.now() - SENSOR_LAG_MS);
    if (deg === null) {
      say(`Sensor OK (tilt ${s.e}°, ${s.d} mm). Waiting for LEGO angle: connect the hub.`);
      continue;
    }
    const p = { a: wrap360(deg), e: s.e, d: s.d };
    if (p.d) {                          // "no echo" is not a point, so don't store it
      const key = newKey();
      if (isScanner) pending[key] = p;
      addPoint(key, { ...p, t: now() });
    }
    say(`${++count} readings | spin ${p.a}°, tilt ${p.e}°, ${p.d ? p.d + ' mm' : 'no echo'}` +
        (isScanner ? ' | uploading' : ' | local only'));
  }
}

// ---------- LEGO SPIKE hub (stock firmware) ----------
const GEAR_RATIO = 1;      // motor turns for ONE platform turn
const SPIN_DIR = 1;        // -1 if the map is mirrored
const MOTOR_PORT = 0;      // 0 = port A
let zero = null, motorNow = null, shownAt = 0;

function onSpikeMessage(msg) {
  const position = motorPosition(msg, MOTOR_PORT);
  if (position === null) return;
  const t = performance.now();
  motorNow = position;
  if (zero === null) zero = position;
  const deg = SPIN_DIR * (position - zero) / GEAR_RATIO;
  angles.push({ t, deg });
  if (angles.length > 50) angles.shift();
  if (!count && t - shownAt > 500) {            // before sensor data: show the angle for checking
    shownAt = t;
    say(`LEGO angle: ${wrap360(deg)}° (waiting for micro:bit data)`);
  }
}

$('hub').onclick = async () => {
  if (!navigator.bluetooth) return say('No Web Bluetooth. Use Chrome on your Pixel.');
  try {
    if (demoTimer) return say('Tap Demo again to leave the demo first.');
    angles.length = 0; zero = null; motorNow = null;
    await connectSpike(onSpikeMessage, () => {
      angles.length = 0; motorNow = null;
      say('LEGO hub disconnected. Tap Connect LEGO hub again.');
    });
    say('LEGO hub connected.');
  } catch (e) { say('LEGO hub: ' + e.message); }
};

$('front').onclick = () => {
  if (motorNow === null) return say('Connect the LEGO hub first.');
  zero = motorNow;
  angles.length = 0;
  say('Front set to the direction it faces now.');
};

$('connect').onclick = async () => {
  if (!navigator.bluetooth) return say('No Web Bluetooth. Use Chrome on Android, or Bluefy on iPhone.');
  try {
    if (demoTimer) return say('Tap Demo again to leave the demo first.');
    // requestDevice must run straight from the tap
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: 'BBC micro:bit' }], optionalServices: [UART] });
    device.addEventListener('gattserverdisconnected', () => say('Radar disconnected. Tap Connect again.'));
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(UART);
    const chars = await service.getCharacteristics();
    const incoming = chars.find(c => c.properties.indicate || c.properties.notify);
    await ready;
    isScanner = await claimRoom().catch(() => false);
    buffer = '';
    incoming.addEventListener('characteristicvaluechanged', onBytes);
    await incoming.startNotifications();
    navigator.wakeLock?.request('screen').catch(() => {});
    say(isScanner ? 'micro:bit connected. Now connect the LEGO hub.' : 'micro:bit connected, but this phone cannot upload to this room.');
  } catch (e) { say('Bluetooth: ' + e.message); }
};

// ---------- Clear: affects only this user ----------
function setCleared(value) {
  clearedAt = value ?? now();
  dirty = true;
  if (fb) {
    fb.set(fb.ref(fb.database, `users/${uid}/rooms/${room}/clearedAt`),
      value ?? fb.serverTimestamp()).catch(e => say('Could not save: ' + e.message));
  }
}
$('clear').onclick = () => setCleared(null);
$('restore').onclick = () => setCleared(0);

// ---------- Demo: fake 4 m x 3 m room, never uploaded ----------
$('demo').onclick = () => {
  if (demoTimer) { location.reload(); return; }
  if (isScanner) return say('Reload the page before using the demo.');
  say('Demo: drag to rotate, pinch to zoom, double tap to reset.');
  let i = 0;
  demoTimer = setInterval(() => {
    for (let n = 0; n < 12; n++, i++) {
      const a = (i * 3) % 360, e = -30 + (Math.floor(i / 120) % 7) * 10;
      const [x, , z] = toXYZ({ a, e, d: 1000 });
      const flat = Math.min(2 / Math.abs(x || 1e-9), 1.5 / Math.abs(z || 1e-9));
      const d = Math.round(1000 * flat);
      points.set(binKey({ a, e }), { a, e, d: d <= 3000 ? d : 0, t: now() });
    }
    dirty = true;
  }, 50);
};
