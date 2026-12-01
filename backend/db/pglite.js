// ตัวแปลง DB สำหรับเครื่อง dev ที่ไม่มี MariaDB — เปิดใช้เมื่อ .env ตั้ง DB_DRIVER=pglite เท่านั้น
// ให้ query(sql, params) หน้าตาเหมือนของ mariadb เพื่อไม่ต้องแก้ SQL ใน index.js / gpio.js
// PGlite เป็น Postgres จึงต้องแปลง syntax ของ MariaDB ที่ใช้อยู่ให้ Postgres เข้าใจ
// หมายเหตุ: แปลงเฉพาะรูปแบบที่ repo นี้ใช้ ก่อน deploy ต้องเทสกับ MariaDB จริงอีกรอบ
const path = require('path');

// เก็บข้อมูลไว้ในโฟลเดอร์นี้ (อยู่ใน .gitignore) ปิดเปิด server แล้วข้อมูลยังอยู่
const DATA_DIR = process.env.PGLITE_DIR || path.join(__dirname, '..', 'pglite-data');

let dbPromise = null;
// primary key ของแต่ละตาราง จำไว้ตอน CREATE TABLE เพื่อใช้แปลง ON DUPLICATE KEY เป็น ON CONFLICT (pk)
const primaryKeys = {};

function getDb() {
  // PGlite เป็น ESM จึงโหลดด้วย import() และโหลดครั้งเดียว
  if (!dbPromise) {
    dbPromise = import('@electric-sql/pglite').then(async ({ PGlite }) => {
      const db = new PGlite(DATA_DIR);
      await db.waitReady;
      console.log(`[pglite] dev DB at ${DATA_DIR}`);
      return db;
    });
  }
  return dbPromise;
}

function translateCreateTable(sql) {
  const m = sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i);
  const pk = sql.match(/(\w+)\s+[^,\n]*PRIMARY KEY/i);
  if (m && pk) primaryKeys[m[1]] = pk[1];
  return sql
    // Postgres ไม่มี unsigned / TINYINT
    .replace(/TINYINT\s+UNSIGNED/gi, 'SMALLINT')
    .replace(/\bTINYINT\b/gi, 'SMALLINT')
    .replace(/\b(MEDIUMTEXT|LONGTEXT)\b/gi, 'TEXT')
    .replace(/\b(LONGBLOB|MEDIUMBLOB|BLOB)\b/gi, 'BYTEA')
    // TIMESTAMPTZ ไม่ใช่ TIMESTAMP — แบบไม่มี timezone node จะอ่านเป็นเวลาเครื่อง ทำให้เวลาเพี้ยน 7 ชม.
    .replace(/\bDATETIME\b/gi, 'TIMESTAMPTZ')
    // Postgres ไม่มี ON UPDATE — ทุกจุดที่ upsert ใน repo ตั้ง updated_at = NOW() เองอยู่แล้ว
    .replace(/\s+ON UPDATE CURRENT_TIMESTAMP/gi, '');
}

function translateUpsert(sql) {
  const table = (sql.match(/INSERT INTO\s+(\w+)/i) || [])[1];
  const pk = primaryKeys[table];
  if (!pk) throw new Error(`[pglite] ไม่รู้ primary key ของตาราง ${table} — ต้องเรียก CREATE TABLE ก่อน`);
  return sql
    .replace(/ON DUPLICATE KEY UPDATE/i, `ON CONFLICT (${pk}) DO UPDATE SET`)
    .replace(/VALUES\((\w+)\)/g, 'EXCLUDED.$1');
}

function translate(sql) {
  let out = sql;
  if (/^\s*CREATE TABLE/i.test(out)) out = translateCreateTable(out);
  if (/ON DUPLICATE KEY UPDATE/i.test(out)) out = translateUpsert(out);
  // placeholder ของ mariadb คือ ? ส่วน Postgres ใช้ $1, $2, ...
  let i = 0;
  return out.replace(/\?/g, () => `$${++i}`);
}

// bytea กลับมาเป็น Uint8Array แต่ express res.send() ส่ง Buffer เป็นไฟล์ได้ ส่ง Uint8Array จะกลายเป็น JSON
function toBuffers(row) {
  for (const k of Object.keys(row)) {
    if (row[k] instanceof Uint8Array && !Buffer.isBuffer(row[k])) row[k] = Buffer.from(row[k]);
  }
  return row;
}

async function query(sql, params = []) {
  const db = await getDb();
  try {
    const res = await db.query(translate(sql), params);
    if (/^\s*SELECT/i.test(sql)) return res.rows.map(toBuffers);
    // คืนรูปแบบใกล้เคียง OkPacket ของ mariadb
    return { affectedRows: res.affectedRows ?? 0 };
  } catch (err) {
    console.error('Database query error:', err);
    throw err;
  }
}

module.exports = { query };
