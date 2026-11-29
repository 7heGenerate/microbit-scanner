// LEGO SPIKE Prime Bluetooth protocol (stock LEGO firmware)
export const SPIKE_SERVICE = '0000fd02-0000-1000-8000-00805f9b34fb';
const SPIKE_RX = '0000fd02-0001-1000-8000-00805f9b34fb';   // we write to this
const SPIKE_TX = '0000fd02-0002-1000-8000-00805f9b34fb';   // hub notifies on this

const END = 0x02, PRIORITY = 0x01, MAX_BLOCK = 84, OFFSET = 2, NO_DELIMITER = 0xff;

export function pack(data) {
  const out = [NO_DELIMITER];
  let codeAt = 0, block = 1;
  for (const byte of data) {
    if (byte > END) { out.push(byte); block++; }
    if (byte <= END || block > MAX_BLOCK) {
      if (byte <= END) out[codeAt] = byte * MAX_BLOCK + block + OFFSET;
      codeAt = out.length; out.push(NO_DELIMITER); block = 1;
    }
  }
  out[codeAt] = block + OFFSET;
  return new Uint8Array([...out.map(b => b ^ 3), END]);
}

// frame = bytes without the start/end markers
export function unpack(frame) {
  const data = frame.map(b => b ^ 3), out = [];
  const read = code => {
    if (code === NO_DELIMITER) return [null, MAX_BLOCK + 1];
    let value = Math.floor((code - OFFSET) / MAX_BLOCK), size = (code - OFFSET) % MAX_BLOCK;
    if (size === 0) { size = MAX_BLOCK; value--; }
    return [value, size];
  };
  let [value, left] = read(data[0]);
  for (const byte of data.slice(1)) {
    if (--left > 0) { out.push(byte); continue; }
    if (value !== null) out.push(value);
    [value, left] = read(byte);
  }
  return out;
}

// Joins Bluetooth packets back into whole messages
export function createReader(onMessage) {
  let normal = [], urgent = null;
  return bytes => {
    for (const b of bytes) {
      if (b === PRIORITY) urgent = [];
      else if (b === END) {
        const frame = urgent ?? normal;
        if (urgent) urgent = null; else normal = [];
        if (frame.length) onMessage(unpack(frame));
      } else (urgent ?? normal).push(b);
    }
  };
}

// Motor position (degrees) on a port from a DeviceNotification, or null. Port 0 = A.
const SIZES = { 0x00: 2, 0x01: 21, 0x02: 26, 0x0a: 12, 0x0b: 4, 0x0c: 9, 0x0d: 4, 0x0e: 11 };
export function motorPosition(msg, port) {
  if (msg[0] !== 0x3c) return null;
  let i = 3;
  while (i < msg.length) {
    const size = SIZES[msg[i]];
    if (!size || i + size > msg.length) return null;
    if (msg[i] === 0x0a && msg[i + 1] === port)
      return new DataView(new Uint8Array(msg.slice(i + 8, i + 12)).buffer).getInt32(0, true);
    i += size;
  }
  return null;
}

// Connects and asks the hub to stream its motor position. No Python Bluetooth code needed.
export async function connectSpike(onMessage, onDisconnect) {
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SPIKE_SERVICE] }] });
  device.addEventListener('gattserverdisconnected', onDisconnect);
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(SPIKE_SERVICE);
  const rx = await service.getCharacteristic(SPIKE_RX);
  const tx = await service.getCharacteristic(SPIKE_TX);
  const send = msg => rx.writeValueWithoutResponse(pack(msg));

  let gotInfo;
  const info = new Promise((resolve, reject) => {
    gotInfo = resolve;
    setTimeout(() => reject(new Error('hub did not answer')), 5000);
  });
  const read = createReader(msg => { if (msg[0] === 0x01) gotInfo(); else onMessage(msg); });
  tx.addEventListener('characteristicvaluechanged', e => {
    const v = e.target.value;
    read(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  });
  await tx.startNotifications();
  await send([0x00]);                  // InfoRequest: must be first
  await info;
  await send([0x28, 50, 0]);           // send device data every 50 ms
}
