#!/usr/bin/env node
// 以 base.apk 为容器重建 APK：
//   - 保留 AndroidManifest.xml / resources.arsc / kotlin/* 等原有条目（Manifest 与资源逐字节不变）
//   - 替换 classes.dex（Java 版）
//   - 用 src/web/ 覆盖 assets/（含新面板与 nfc-write.js）
//   - 删除旧的 v1 签名文件（META-INF/TYYZ.SF、TYYZ.RSA、MANIFEST.MF）
// 用法: node pack.mjs <base.apk> <classes.dex> <webDir> <out.apk>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function parseZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central header at ' + p);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const nl = buf.readUInt16LE(lho + 26);
    const el2 = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + nl + el2;
    const raw = Buffer.from(buf.subarray(dataStart, dataStart + csize));
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    entries.push({ name, method, flags, crc, csize, usize, raw, data });
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosTime(d) {
  const time = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() / 2) & 0x1F);
  const date = (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
  return { time, date };
}

function buildZip(entries) {
  const now = dosTime(new Date());
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const data = e.data;
    const crc = crc32(data);
    let method, out;
    if (e.method === 0) {
      method = 0;
      out = data;
    } else {
      method = 8;
      out = zlib.deflateRawSync(data, { level: 9 });
    }
    const nameBuf = Buffer.from(e.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(now.time, 10);
    local.writeUInt16LE(now.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(out.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, out);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(now.time, 12);
    central.writeUInt16LE(now.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(out.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += 30 + nameBuf.length + out.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const [baseApk, dexPath, webDir, outPath] = process.argv.slice(2);
if (!baseApk || !dexPath || !webDir || !outPath) {
  console.error('usage: node pack.mjs <base.apk> <classes.dex> <webDir> <out.apk>');
  process.exit(2);
}

const baseEntries = parseZip(fs.readFileSync(baseApk));
const dex = fs.readFileSync(dexPath);

const webFiles = [];
const walk = (dir, rel) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, e.name);
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(fp, r);
    else webFiles.push({ rel: r, data: fs.readFileSync(fp) });
  }
};
walk(webDir, '');

const replaced = [];
const out = [];
const seen = new Set();

for (const e of baseEntries) {
  if (/^META-INF\/(TYYZ\.SF|TYYZ\.RSA|MANIFEST\.MF)$/i.test(e.name)) continue; // 旧签名
  if (e.name === 'classes.dex') {
    out.push({ name: 'classes.dex', method: 8, flags: 0x0800, data: dex, raw: null, crc: 0, csize: 0, usize: 0 });
    replaced.push('classes.dex');
    continue;
  }
  if (e.name.startsWith('assets/')) continue; // 整体替换为新的 web 资产
  out.push(e);
  seen.add(e.name);
}
for (const f of webFiles) {
  const name = 'assets/' + f.rel;
  if (seen.has(name)) throw new Error('duplicate entry ' + name);
  out.push({ name, method: 8, flags: 0x0800, data: f.data, raw: null, crc: 0, csize: 0, usize: 0 });
}

// 原有 assets/bridge.py 等桌面工具保留（覆盖式写入已在 webFiles 内）
fs.writeFileSync(outPath, buildZip(out));
console.log('entries out:', out.length);
console.log('web files added:', webFiles.length);
console.log('replaced:', replaced.join(', '));
console.log('kept:', out.filter(e => !e.name.startsWith('assets/')).map(e => e.name).join(', '));
console.log('bytes:', fs.statSync(outPath).size);
