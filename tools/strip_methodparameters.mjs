#!/usr/bin/env node
// 去掉 .class 里的 MethodParameters 属性。
// 原因：JDK 25 的 javac 会给匿名内部类构造函数的 synthetic 参数写出 name_index = 0 的
// MethodParameters，build-tools 34 自带的 d8(R8 8.2.2) 解析该属性时空指针崩溃。
// 用法: node strip_methodparameters.mjs <classesDir>
import fs from 'node:fs';
import path from 'node:path';

function strip(buf) {
  if (buf.length < 10 || buf.readUInt32BE(0) !== 0xCAFEBABE) throw new Error('not a class file');
  const cpCount = buf.readUInt16BE(8);
  const utf8 = new Map();
  let p = 10;
  for (let i = 1; i < cpCount; i++) {
    const tag = buf[p];
    if (tag === 1) {
      const len = buf.readUInt16BE(p + 1);
      utf8.set(i, buf.toString('utf8', p + 3, p + 3 + len));
      p += 3 + len;
    } else if (tag === 3 || tag === 4) {
      p += 5;
    } else if (tag === 5 || tag === 6) {
      p += 9; i++;
    } else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
      p += 3;
    } else if (tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
      p += 5;
    } else if (tag === 15) {
      p += 4;
    } else {
      throw new Error('unknown constant pool tag ' + tag);
    }
  }

  const out = [buf.subarray(0, p)];          // header + constant pool 原样保留
  out.push(buf.subarray(p, p + 6));          // access_flags, this_class, super_class
  p += 6;

  const ifcCount = buf.readUInt16BE(p);
  out.push(buf.subarray(p, p + 2 + ifcCount * 2));
  p += 2 + ifcCount * 2;

  for (let list = 0; list < 2; list++) {     // fields, then methods
    const count = buf.readUInt16BE(p);
    out.push(buf.subarray(p, p + 2));
    p += 2;
    for (let i = 0; i < count; i++) {
      out.push(buf.subarray(p, p + 6));      // access, name, descriptor
      p += 6;
      const attrCount = buf.readUInt16BE(p);
      let q = p + 2;
      const kept = [];
      for (let a = 0; a < attrCount; a++) {
        const nameIdx = buf.readUInt16BE(q);
        const len = buf.readUInt32BE(q + 2);
        const name = utf8.get(nameIdx);
        if (name !== 'MethodParameters') kept.push([q, len]);
        q += 6 + len;
      }
      const cntBuf = Buffer.alloc(2);
      cntBuf.writeUInt16BE(kept.length, 0);
      out.push(cntBuf);
      for (const [start, len] of kept) out.push(buf.subarray(start, start + 6 + len));
      p = q;
    }
  }

  const classAttrCount = buf.readUInt16BE(p);
  let q = p + 2;
  const kept = [];
  for (let a = 0; a < classAttrCount; a++) {
    const nameIdx = buf.readUInt16BE(q);
    const len = buf.readUInt32BE(q + 2);
    const name = utf8.get(nameIdx);
    if (name !== 'MethodParameters') kept.push([q, len]);
    q += 6 + len;
  }
  const cntBuf = Buffer.alloc(2);
  cntBuf.writeUInt16BE(kept.length, 0);
  out.push(cntBuf);
  for (const [start, len] of kept) out.push(buf.subarray(start, start + 6 + len));
  return Buffer.concat(out);
}

const dir = process.argv[2];
if (!dir) { console.error('usage: node strip_methodparameters.mjs <classesDir>'); process.exit(2); }
let files = 0, changed = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const fp = path.join(d, e.name);
    if (e.isDirectory()) walk(fp);
    else if (e.name.endsWith('.class')) {
      files++;
      const buf = fs.readFileSync(fp);
      const nb = strip(buf);
      if (nb.length !== buf.length) { fs.writeFileSync(fp, nb); changed++; }
    }
  }
};
walk(dir);
console.log('class files:', files, ' rewritten:', changed);
