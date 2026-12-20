#!/usr/bin/env node
// 静态验收：对比 base.apk 与产物 APK 的 Manifest/资源/资产/dex 内容。
// 用法: node tests/apk-verify.mjs <base.apk> <out.apk> <webDir>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const nl = buf.readUInt16LE(lho + 26), el2 = buf.readUInt16LE(lho + 28);
    const ds = lho + 30 + nl + el2;
    const raw = buf.subarray(ds, ds + csize);
    out[name] = { method, data: method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw) };
    p += 46 + nlen + elen + clen;
  }
  return out;
}

function dexStrings(dex) {
  const size = dex.readUInt32LE(0x38), off = dex.readUInt32LE(0x3C);
  const strs = [];
  const uleb = (o) => { let v = 0, s = 0; while (true) { const x = dex[o++]; v |= (x & 0x7f) << s; if (!(x & 0x80)) break; s += 7; } return [v, o]; };
  for (let i = 0; i < size; i++) {
    const so = dex.readUInt32LE(off + i * 4);
    const [, start] = uleb(so);
    let q = start, s = '';
    while (dex[q] !== 0) {
      const c = dex[q];
      if (c < 0x80) { s += String.fromCharCode(c); q++; }
      else if ((c & 0xE0) === 0xC0) { s += String.fromCharCode(((c & 0x1F) << 6) | (dex[q + 1] & 0x3F)); q += 2; }
      else if ((c & 0xF0) === 0xE0) { s += String.fromCharCode(((c & 0x0F) << 12) | ((dex[q + 1] & 0x3F) << 6) | (dex[q + 2] & 0x3F)); q += 3; }
      else q++;
    }
    strs.push(s);
  }
  return strs;
}

const [basePath, outPath, webDir] = process.argv.slice(2);
const base = readZip(fs.readFileSync(basePath));
const out = readZip(fs.readFileSync(outPath));

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
};

check('AndroidManifest.xml 与 base.apk 逐字节一致',
  base['AndroidManifest.xml'].data.equals(out['AndroidManifest.xml'].data));
check('resources.arsc 与 base.apk 逐字节一致',
  base['resources.arsc'].data.equals(out['resources.arsc'].data));
check('resources.arsc 未压缩（STORE）', out['resources.arsc'].method === 0);
check('classes.dex 已替换', !base['classes.dex'].data.equals(out['classes.dex'].data));

const dex = dexStrings(out['classes.dex'].data);
const need = ['Ltop/tyyz2415/cardreader/NfcWriter;', 'Ltop/tyyz2415/cardreader/Water;', 'Ltop/tyyz2415/cardreader/NfcAWriter;',
              'Ltop/tyyz2415/cardreader/NfcReader;', 'Ltop/tyyz2415/cardreader/MainActivity;',
              'Ltop/tyyz2415/cardreader/CardIo;', 'Ltop/tyyz2415/cardreader/MifareClassicIo;',
              'Ltop/tyyz2415/cardreader/VirtualCardIo;', 'Ltop/tyyz2415/cardreader/SelfTest;',
              'startWrite', 'startRead', 'onAndroidNfcWriteResult', 'onAndroidNfcResult', 'writeStatus', 'isAvailable',
              'setMode', 'modeReason', 'virtualInfo', 'virtualKeys', 'getDumpHex', 'setDumpHex', 'resetVirtualCard', 'selfTest',
              'virtual_card.dump', 'demo.dump', 'sectorKeys', 'allowTrailer'];
for (const n of need) check('dex 含符号 ' + n, dex.some(s => s === n || s.includes(n)));
check('dex 不含旧签名回调用法 onAndroidNfcResult 仍保留（兼容旧 JS）', dex.some(s => s.includes('onAndroidNfcResult')));

const assetsIndex = out['assets/index.html'].data.toString('utf8');
check('assets/index.html 含写余额面板', assetsIndex.includes('nfcWritePanel'));
check('assets/index.html 加载 nfc-write.js', assetsIndex.includes('js/nfc-write.js'));
check('assets/index.html 含卡片来源选择', assetsIndex.includes('id="nw_mode"'));
check('assets/index.html 含虚拟卡面板', assetsIndex.includes('id="nw_vcard_info"'));
check('assets/js/nfc-write.js 存在', !!out['assets/js/nfc-write.js']);
const nfcWrite = out['assets/js/nfc-write.js'].data.toString('utf8');
check('nfc-write.js 调用 startWrite', nfcWrite.includes('startWrite'));
check('nfc-write.js 注册结果回调', nfcWrite.includes('onAndroidNfcWriteResult'));
const srcNfc = fs.readFileSync(path.join(webDir, 'js', 'nfc-write.js'), 'utf8');
check('APK 内 nfc-write.js 与源码一致', nfcWrite === srcNfc);
check('assets/demo.dump 存在且 1024 字节', !!out['assets/demo.dump'] && out['assets/demo.dump'].data.length === 1024,
  out['assets/demo.dump'] ? String(out['assets/demo.dump'].data.length) : 'missing');
check('assets/demo.dump 与测试夹具一致', !!out['assets/demo.dump'] &&
  out['assets/demo.dump'].data.equals(fs.readFileSync(path.join(webDir, 'demo.dump'))));
check('assets/bridge.py 保留（桌面工具）', !!out['assets/bridge.py']);
check('assets/js/pn532.js 保留', !!out['assets/js/pn532.js']);

check('旧作者签名 META-INF/TYYZ.SF 已移除', !out['META-INF/TYYZ.SF']);
check('旧作者签名 META-INF/TYYZ.RSA 已移除', !out['META-INF/TYYZ.RSA']);
check('新 v1 签名块 META-INF/NFCWRITE.SF 存在', !!out['META-INF/NFCWRITE.SF']);
check('新 v1 签名 META-INF/MANIFEST.MF 存在', !!out['META-INF/MANIFEST.MF']);
check('APK 体积 > 60KB', fs.statSync(outPath).size > 60000, String(fs.statSync(outPath).size));

console.log('PASS ' + pass + ' / FAIL ' + fail);
if (fail > 0) process.exit(1);
