#!/usr/bin/env node
// 在 Node 里用最小 DOM stub 求值网页端 core.js + editor.js，
// 验证：①与 Java 实现逐字节一致（对照 build/test-vectors.json）
//       ②真实 dump 复算一致
//       ③nfc-write.js 语法正确
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2] || '.';
const web = path.join(root, 'src', 'web');
const coreSrc = fs.readFileSync(path.join(web, 'js', 'core.js'), 'utf8');
const editorSrc = fs.readFileSync(path.join(web, 'js', 'editor.js'), 'utf8');
const nfcWriteSrc = fs.readFileSync(path.join(web, 'js', 'nfc-write.js'), 'utf8');
const androidNfcSrc = fs.readFileSync(path.join(web, 'js', 'android-nfc.js'), 'utf8');
const vectorsPath = path.join(root, 'build', 'test-vectors.json');
const dumpPath = path.join(root, 'tests', 'fixtures', 'demo.dump');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + '  -> ' + (detail || '')); }
};

function fakeEl(id) {
  return {
    id, value: '', textContent: '', innerHTML: '', className: '', checked: false,
    disabled: false, style: {}, dataset: {}, files: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, appendChild() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, focus() {}, select() {}, remove() {},
    getAttribute() { return null; }, setAttribute() {}, scrollTop: 0, scrollHeight: 0
  };
}
const doc = {
  getElementById: (id) => fakeEl(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  createElement: () => fakeEl('created'),
  body: fakeEl('body'),
  execCommand: () => true
};
const win = { navigator: { clipboard: null }, document: doc, AndroidNfc: null };

const factory = new Function(
  'window', 'document', 'TextDecoder', 'navigator', 'console', 'navigator_serial',
  coreSrc + '\n' + editorSrc + '\n' +
  'return { crc16ccitt, parseCard, edWater1: typeof edWater1 === "function" ? edWater1 : null,' +
  ' edWater2: typeof edWater2 === "function" ? edWater2 : null, fromHex, toHex, deriveS123, deriveS4A, S4B };'
);
const api = factory(win, doc, TextDecoder, { }, console, null);

// ---------- 1. 语法检查新脚本 ----------
try {
  new Function('window', 'document', 'Uint8Array', nfcWriteSrc);
  check('nfc-write.js 语法正确', true);
  new Function('window', 'document', 'Uint8Array', androidNfcSrc);
  check('android-nfc.js 语法正确', true);
} catch (e) {
  check('nfc-write.js 语法正确', false, e.message);
}

// ---------- 2. 已知向量 ----------
check('JS crc16ccitt([05 DC]) ^ 0x20F5 == 0xD5F1',
  ((api.crc16ccitt([0x05, 0xDC]) ^ 0x20F5) & 0xFFFF) === 0xD5F1,
  String((api.crc16ccitt([0x05, 0xDC]) ^ 0x20F5) & 0xFFFF));

// ---------- 3. 与 Java 向量对照 ----------
const vec = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));
const toHex = (bytes) => Array.from(bytes).map(b => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0')).join('');
let caseFail = 0, caseTotal = 0;
for (const c of vec.cases) {
  caseTotal++;
  const d1 = new Uint8Array(1024);
  api.edWater1(d1, (c.fen / 100).toFixed(2));
  const got1 = toHex(d1.slice(9 * 64 + 16, 9 * 64 + 32));
  const d2 = new Uint8Array(1024);
  api.edWater2(d2, (c.fen / 100).toFixed(2), c.b4, c.b10);
  const got2 = toHex(d2.slice(4 * 64, 4 * 64 + 16));
  if (got1 !== c.water1) { caseFail++; console.log('    w1 mismatch fen=' + c.fen + ' js=' + got1 + ' java=' + c.water1); }
  if (got2 !== c.water2) { caseFail++; console.log('    w2 mismatch fen=' + c.fen + ' b4=' + c.b4 + ' b10=' + c.b10 + ' js=' + got2 + ' java=' + c.water2); }
}
check('JS 与 Java 生成块逐字节一致（' + caseTotal + ' 组用例）', caseFail === 0, caseFail + ' 处不一致');

// ---------- 4. 真实 dump 复算 ----------
const dump = new Uint8Array(fs.readFileSync(dumpPath));
const parsed = api.parseCard(Array.from(dump));
check('parseCard 读到水控1 1500 分', parsed.w1 && parsed.w1.balance === 1500, JSON.stringify(parsed.w1 && parsed.w1.balance));
check('parseCard 读到水控2 1500 分', parsed.w2 && parsed.w2.balance === 1500, String(parsed.w2 && parsed.w2.balance));
check('parseCard 水控2 校验通过', parsed.w2 && parsed.w2.ok === true);
check('parseCard 水控1 CRC 通过', parsed.w1 && parsed.w1.ok === true);
check('parseCard 水控1 B37==B38 镜像', parsed.w1 && parsed.w1.mirror === true);

const copy1 = new Uint8Array(dump);
api.edWater1(copy1, '15.00');
const b37 = toHex(copy1.slice(9 * 64 + 16, 9 * 64 + 32));
const b38 = toHex(copy1.slice(9 * 64 + 32, 9 * 64 + 48));
const origB37 = toHex(dump.slice(9 * 64 + 16, 9 * 64 + 32));
check('edWater1 复算 B37 == dump 原块', b37 === origB37, b37 + ' vs ' + origB37);
check('edWater1 同步镜像 B38', b38 === b37, b38);

const copy2 = new Uint8Array(dump);
api.edWater2(copy2, '15.00', parsed.w2.b4, parsed.w2.b10);
const b16 = toHex(copy2.slice(4 * 64, 4 * 64 + 16));
const b18 = toHex(copy2.slice(4 * 64 + 32, 4 * 64 + 48));
const origB16 = toHex(dump.slice(4 * 64, 4 * 64 + 16));
check('edWater2 复算 B16 == dump 原块', b16 === origB16, b16 + ' vs ' + origB16);
check('edWater2 同步镜像 B18', b18 === b16, b18);

// ---------- 5. 密钥推导对照 ----------
const uid = [0x37, 0x79, 0xF9, 0x69];
check('JS deriveS4A == 04C8860696 81', toHex(api.deriveS4A(uid)) === '04C886069681', toHex(api.deriveS4A(uid)));
check('JS deriveS123 == 62FADD835FBE', toHex(api.deriveS123(uid)) === '62FADD835FBE', toHex(api.deriveS123(uid)));

// ---------- 6. index.html 面板/脚本检查 ----------
const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
for (const id of ['nfcWritePanel', 'nw_w1', 'nw_w2', 'nw_b4', 'nw_b10', 'btnNfcWrite', 'nw_dry', 'nw_verify', 'js/nfc-write.js',
                  'nw_mode', 'nw_modeNote', 'nw_vcard_info', 'btnNwExport', 'btnNwReset', 'btnNwSelfTest', 'nw_file']) {
  check('index.html 含 ' + id, html.includes(id));
}
check('index.html 已去掉 ?v= 缓存参数', !/\?v=/.test(html));

// ---------- 7. 虚拟卡/双后端契约 ----------
check('nfc-write.js 传 expectedUid（防贴错卡）', nfcWriteSrc.includes('expectedUid'));
check('nfc-write.js 调用 getDumpHex（导出虚拟卡）', nfcWriteSrc.includes('getDumpHex'));
check('nfc-write.js 调用 virtualInfo/virtualKeys', nfcWriteSrc.includes('virtualInfo') && nfcWriteSrc.includes('virtualKeys'));
check('nfc-write.js 调用 setMode（切换来源）', nfcWriteSrc.includes('setMode'));
check('nfc-write.js 调用 selfTest（设备内自检）', nfcWriteSrc.includes('selfTest'));
check('android-nfc.js 按 mode 区分真机/虚拟卡', androidNfcSrc.includes('AndroidNfc.mode()') && androidNfcSrc.includes('虚拟卡'));

console.log('PASS ' + pass + ' / FAIL ' + fail);
if (fail > 0) process.exit(1);
