#!/usr/bin/env node
// ใส่ข้อมูลทดสอบสำหรับเครื่อง dev — ห้ามรันกับ production (จะทับชุดคำถามจริงได้ถ้าใส่ --force)
// ใส่ผ่าน API จริงทั้งหมด ไม่เขียนลง DB ตรงๆ เพื่อให้ผ่านการตรวจข้อมูลแบบเดียวกับหน้า editor
//
// ใช้:  npm run seed                 (ข้ามส่วนที่มีข้อมูลอยู่แล้ว)
//       npm run seed -- --force      (ทับชุดคำถาม + ลบผลการเล่นเดิมแล้วใส่ใหม่)
//       npm run seed -- --url=http://localhost:5000
const zlib = require('zlib');

const FORCE = process.argv.includes('--force');
const urlArg = process.argv.find((a) => a.startsWith('--url='));
const BASE = (urlArg ? urlArg.slice(6) : `http://localhost:${process.env.PORT || 5000}`).replace(/\/$/, '');
const API = `${BASE}/api`;
// URL รูปที่เก็บในชุดคำถาม ต้องเป็น path ที่ frontend เรียกได้ (ผ่าน /I-DOJO) เหมือนที่ uploadImage() ใน gameStore.ts คืนให้
const IMAGE_URL_PREFIX = '/I-DOJO/api/images/';
// ขนาดรูปป้ายที่สร้าง (px) — อัตราส่วนเดียวกับรูปตัวอย่างใน editor
const IMG_W = 320;
const IMG_H = 180;

// กันพลาดยิงใส่เครื่องจริง: ยอมเฉพาะ localhost
const host = new URL(BASE).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  console.error(`หยุด: ${BASE} ไม่ใช่ localhost — สคริปต์นี้ใช้กับเครื่อง dev เท่านั้น ห้ามรันกับ production`);
  process.exit(1);
}

// ---------------------------------------------------------------- วาดรูป PNG (ไม่ต้องพึ่งแพ็กเกจ/ไฟล์ภายนอก)
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function makeCanvas(bg) {
  const px = Buffer.alloc(IMG_W * IMG_H * 3);
  const set = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= IMG_W || y >= IMG_H) return;
    const i = (y * IMG_W + x) * 3;
    px[i] = r; px[i + 1] = g; px[i + 2] = b;
  };
  const fill = (test, color) => {
    for (let y = 0; y < IMG_H; y++) for (let x = 0; x < IMG_W; x++) if (test(x, y)) set(x, y, color);
  };
  fill(() => true, bg);
  return {
    rect: (x0, y0, w, h, c) => fill((x, y) => x >= x0 && x < x0 + w && y >= y0 && y < y0 + h, c),
    circle: (cx, cy, r, c) => fill((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r, c),
    // สามเหลี่ยมยอดแหลมด้านบน (ป้ายเตือน)
    triangle: (cx, top, size, c) =>
      fill((x, y) => y >= top && y <= top + size && Math.abs(x - cx) <= (y - top) * 0.577, c),
    // แถบเฉียงจากซ้ายบนลงขวาล่าง ใช้ทำขีดในป้ายห้าม
    diagonal: (cx, cy, r, thick, c) =>
      fill((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r && Math.abs((x - cx) - (y - cy)) <= thick, c),
    png: () => {
      const raw = Buffer.alloc((IMG_W * 3 + 1) * IMG_H);
      for (let y = 0; y < IMG_H; y++) px.copy(raw, y * (IMG_W * 3 + 1) + 1, y * IMG_W * 3, (y + 1) * IMG_W * 3);
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(IMG_W, 0);
      ihdr.writeUInt32BE(IMG_H, 4);
      ihdr[8] = 8; // bit depth
      ihdr[9] = 2; // RGB
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
      ]);
    },
  };
}

const WHITE = [255, 255, 255];
const BLACK = [17, 17, 19];
const RED = [220, 0, 0];
const YELLOW = [255, 214, 10];
const BLUE = [30, 64, 175];
const GREEN = [22, 163, 74];
const GREY = [161, 161, 170];

const IMAGES = {
  prohibition: () => {
    const c = makeCanvas(WHITE);
    c.circle(160, 90, 70, RED);
    c.circle(160, 90, 54, WHITE);
    c.diagonal(160, 90, 60, 9, RED);
    return c.png();
  },
  warning: () => {
    const c = makeCanvas(WHITE);
    c.triangle(160, 18, 144, BLACK);
    c.triangle(160, 36, 112, YELLOW);
    c.rect(154, 80, 12, 40, BLACK);
    c.rect(154, 128, 12, 12, BLACK);
    return c.png();
  },
  mandatory: () => {
    const c = makeCanvas(WHITE);
    c.circle(160, 90, 70, BLUE);
    c.circle(160, 62, 12, WHITE);
    c.rect(150, 80, 20, 52, WHITE);
    return c.png();
  },
  safe: () => {
    const c = makeCanvas(WHITE);
    c.rect(70, 20, 180, 140, GREEN);
    c.rect(148, 45, 24, 90, WHITE);
    c.rect(115, 78, 90, 24, WHITE);
    return c.png();
  },
  redTag: () => {
    const c = makeCanvas([244, 244, 245]);
    c.rect(100, 30, 120, 130, RED);
    c.circle(160, 50, 10, WHITE);
    c.rect(120, 80, 80, 8, WHITE);
    c.rect(120, 100, 80, 8, WHITE);
    c.rect(120, 120, 50, 8, WHITE);
    return c.png();
  },
  floorLine: () => {
    const c = makeCanvas(GREY);
    for (let x = -IMG_H; x < IMG_W; x += 40) {
      for (let y = 70; y < 110; y++) c.rect(x + y, y, 20, 1, x % 80 === 0 ? YELLOW : BLACK);
    }
    c.rect(0, 60, IMG_W, 10, YELLOW);
    c.rect(0, 110, IMG_W, 10, YELLOW);
    return c.png();
  },
};

// ---------------------------------------------------------------- เรียก API
async function call(method, path, body) {
  const init = { method, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${API}${path}`, init);
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* ไม่ใช่ JSON */ }
  return { status: res.status, data };
}

async function uploadPng(name, buf) {
  const form = new FormData();
  form.append('image', new Blob([buf], { type: 'image/png' }), `${name}.png`);
  const { status, data } = await call('POST', '/upload', form);
  if (status !== 200 || !data.id) throw new Error(`อัปโหลดรูป ${name} ไม่สำเร็จ (${status}): ${JSON.stringify(data)}`);
  return IMAGE_URL_PREFIX + data.id;
}

// ---------------------------------------------------------------- ชุดคำถาม 5ส
let answerSeq = 0;
const t = (text, correct = false) => ({ id: `ans${++answerSeq}`, type: 'text', text, imageUrl: '', correct });
const img = (text, imageUrl, correct = false) => ({ id: `ans${++answerSeq}`, type: 'image', text, imageUrl, correct });
const mix = (text, imageUrl, correct = false) => ({ id: `ans${++answerSeq}`, type: 'mixed', text, imageUrl, correct });
const q = (type, text, imageUrl = '') => ({ type, text, imageUrl });

function buildPairs(u) {
  return [
    // คำถามข้อความ + ตัวเลือกข้อความ (4 ตัว)
    { id: 's1', question: q('text', 'สะสาง (Seiri) คืออะไร'), answers: [
      t('แยกของที่จำเป็นออกจากของที่ไม่จำเป็น แล้วขจัดของไม่จำเป็นทิ้ง', true),
      t('จัดวางของให้หยิบใช้ง่าย'),
      t('ทำความสะอาดพื้นที่ทำงาน'),
      t('ทำจนเป็นนิสัย'),
    ] },
    { id: 's2', question: q('text', 'สะดวก (Seiton) คืออะไร'), answers: [
      t('จัดวางของให้เป็นระเบียบ หยิบใช้และเก็บคืนได้ง่าย', true),
      t('ตรวจสุขภาพพนักงานประจำปี'),
      t('ทิ้งของที่ไม่ใช้'),
    ] },
    { id: 's3', question: q('text', 'สะอาด (Seiso) คืออะไร'), answers: [
      t('ทำความสะอาดพร้อมตรวจหาสิ่งผิดปกติของเครื่องจักร', true),
      t('ทาสีโรงงานใหม่ทุกปี'),
    ] },
    { id: 's4', question: q('text', 'สุขลักษณะ (Seiketsu) คืออะไร'), answers: [
      t('รักษามาตรฐาน 3ส แรกให้คงอยู่ตลอดไป', true),
      t('จัดของตามสีที่ชอบ'),
      t('ทำความสะอาดเฉพาะวันตรวจ'),
    ] },
    { id: 's5', question: q('text', 'สร้างนิสัย (Shitsuke) คืออะไร'), answers: [
      t('ปฏิบัติตามกฎระเบียบจนเป็นนิสัย', true),
      t('ให้หัวหน้าทำแทน'),
      t('ทำ 5ส เฉพาะเดือนรณรงค์'),
      t('ซื้ออุปกรณ์ใหม่'),
    ] },
    // คำถามรูปล้วน
    { id: 'i1', question: q('image', 'ป้ายแดง', u.redTag), answers: [
      t('ป้ายแดง (Red Tag) ติดของที่ไม่จำเป็นในขั้นสะสาง', true),
      t('ป้ายบอกทางหนีไฟ'),
      t('ป้ายเครื่องจักรพร้อมใช้งาน'),
    ] },
    { id: 'i2', question: q('image', 'เส้นแบ่งพื้นที่', u.floorLine), answers: [
      t('เส้นแบ่งเขตพื้นที่ / ทางเดิน (สะดวก)', true),
      t('ทางม้าลายสำหรับรถยนต์'),
    ] },
    // คำถามข้อความ + รูป
    { id: 'm1', question: q('mixed', 'ป้ายวงกลมขอบแดงมีขีดเฉียงหมายถึง?', u.prohibition), answers: [
      t('ป้ายห้าม (Prohibition)', true),
      t('ป้ายบังคับ (Mandatory)'),
      t('ป้ายเตือน (Warning)'),
    ] },
    { id: 'm2', question: q('mixed', 'ป้ายวงกลมสีน้ำเงินหมายถึง?', u.mandatory), answers: [
      t('ป้ายบังคับให้ปฏิบัติ (Mandatory)', true),
      t('ป้ายห้าม (Prohibition)'),
    ] },
    // ตัวเลือกเป็นรูปล้วน
    { id: 'a1', question: q('text', 'ข้อใดคือป้ายเตือนอันตราย'), answers: [
      img('ป้ายเตือน', u.warning, true),
      img('ป้ายห้าม', u.prohibition),
      img('ป้ายบังคับ', u.mandatory),
      img('ป้ายสภาวะปลอดภัย', u.safe),
    ] },
    // ตัวเลือกเป็นข้อความ + รูป
    { id: 'a2', question: q('text', 'จุดปฐมพยาบาลใช้ป้ายแบบใด'), answers: [
      mix('ป้ายสภาวะปลอดภัย (สีเขียว)', u.safe, true),
      mix('ป้ายเตือน (สีเหลือง)', u.warning),
    ] },
    // คำถามรูป + ตัวเลือกรูป
    { id: 'a3', question: q('image', 'ป้ายเตือน', u.warning), answers: [
      img('ป้ายห้าม', u.prohibition),
      img('ป้ายเตือน', u.warning, true),
      img('ป้ายแดง', u.redTag),
    ] },
  ];
}

const GAME = {
  name: 'I-DOJO - PIT 4 5S (ข้อมูลทดสอบ)',
  jigsawTimeLimitSeconds: 0,
  firstGame: 'jigsaw',
  timeLimitSeconds: 180,
  passPercent: 70,
};

const RECORDS = [
  { title: 'ทีม A', detail: 'เวลา 02:15 ถูก 12/12' },
  { title: 'ทีม B', detail: 'เวลา 02:48 ถูก 10/12' },
  { title: 'ทีม C', detail: 'หมดเวลา ถูก 7/12' },
];

// ---------------------------------------------------------------- main
async function main() {
  console.log(`seed → ${API}${FORCE ? '  (--force)' : ''}`);
  console.log('คำเตือน: ข้อมูลทดสอบสำหรับเครื่อง dev เท่านั้น ห้ามรันกับ production');

  const ping = await call('GET', '/records').catch((e) => {
    throw new Error(`ต่อ backend ที่ ${BASE} ไม่ได้ — เปิด run-dev.bat ก่อน (${e.cause?.code || e.message})`);
  });
  if (ping.status !== 200) throw new Error(`GET /records ได้ ${ping.status}`);

  // ชุดคำถาม
  const existing = await call('GET', '/game');
  if (existing.status === 200 && !FORCE) {
    console.log(`- ชุดคำถาม: มีอยู่แล้ว ("${existing.data.name}") ข้าม — ใส่ --force เพื่อทับ`);
  } else {
    const urls = {};
    for (const [name, draw] of Object.entries(IMAGES)) urls[name] = await uploadPng(name, draw());
    const pairs = buildPairs(urls);
    const { status, data } = await call('PUT', '/game', { ...GAME, pairs });
    if (status !== 200) throw new Error(`PUT /game ได้ ${status}: ${JSON.stringify(data)}`);
    console.log(`- ชุดคำถาม: ใส่ ${pairs.length} ข้อ, อัปโหลดรูป ${Object.keys(urls).length} รูป`);
  }

  // ผลการเล่น (หน้า Dashboard)
  if (ping.data.length > 0 && !FORCE) {
    console.log(`- ผลการเล่น: มีอยู่แล้ว ${ping.data.length} แถว ข้าม — ใส่ --force เพื่อลบแล้วใส่ใหม่`);
  } else {
    if (ping.data.length > 0) {
      const del = await call('DELETE', '/records');
      if (del.status !== 200) throw new Error(`DELETE /records ได้ ${del.status}`);
    }
    for (const r of RECORDS) {
      const { status, data } = await call('POST', '/records', r);
      if (status !== 201) throw new Error(`POST /records ได้ ${status}: ${JSON.stringify(data)}`);
    }
    console.log(`- ผลการเล่น: ใส่ ${RECORDS.length} แถว`);
  }
  console.log('เสร็จ — เปิด http://localhost:5173/I-DOJO/');
}

main().catch((err) => {
  console.error('seed ไม่สำเร็จ:', err.message);
  process.exit(1);
});
