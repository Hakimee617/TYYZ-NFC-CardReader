/* 编辑 dump：表单 → 生成新 dump → 下载 */
/* ================= 编辑 dump（浏览器内完成） ================= */
let editBase = null, editBytes = null, editOriginal = null, editSourceName = "card.dump";
let editOverrides = new Map();   // 十六进制块修改：block -> Uint8Array(16)
let lastReadDump = null;

const edMsgEl = () => document.getElementById("editMsg");
function edMsg(text, cls){ const el = edMsgEl(); el.textContent = text; el.className = "msg" + (cls ? " " + cls : ""); }
function edClamp(v, lo, hi, def){
  const n = Number(v);
  if(isNaN(n)) return def === undefined ? lo : def;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}
function edBlk(d,s,b){ return d.slice(s*64+b*16, s*64+b*16+16); }
function edPut(d,s,b,arr){ d.set(arr, s*64+b*16); }
function edXor(data){ let x=0; for(const b of data) x ^= b; return x; }

/* GBK 编码：用 TextDecoder 反查表生成（只需要 ~2 万次解码，首次略慢） */
let _gbkMap = null;
function gbkMap(){
  if(_gbkMap) return _gbkMap;
  const dec = new TextDecoder("gbk");
  const map = new Map();
  for(let hi=0x81; hi<=0xFE; hi++){
    for(let lo=0x40; lo<=0xFE; lo++){
      if(lo === 0x7F) continue;
      let ch;
      try{ ch = dec.decode(new Uint8Array([hi,lo])); }catch(e){ continue; }
      if(ch && ch.length === 1 && ch !== "\uFFFD" && !map.has(ch)) map.set(ch, [hi,lo]);
    }
  }
  _gbkMap = map;
  return map;
}
function gbkEncode(str){
  const map = gbkMap();
  const out = [];
  for(const ch of String(str)){
    const code = ch.codePointAt(0);
    if(code < 0x80){ out.push(code); continue; }
    const pair = map.get(ch);
    if(!pair) throw new Error("字符无法用 GBK 编码：" + ch);
    out.push(pair[0], pair[1]);
  }
  return out;
}

function edWater1(d, yuan){
  const fen = edClamp(Number(yuan) * 100, 0, 65535, 0);
  const bal = [(fen>>8)&0xFF, fen&0xFF];
  const crc = crc16ccitt(bal) ^ 0x20F5;
  const blk = new Uint8Array([0x10,0xAC,0x0C,0xAF, bal[0],bal[1], (crc>>8)&0xFF, crc&0xFF, 0,0,0,0,0,0,0,0]);
  edPut(d,9,1,blk); edPut(d,9,2,blk);
  return fen;
}

function edWater2(d, yuan, count, counter){
  const fen = edClamp(Number(yuan) * 100, 0, 65535, 0);
  const b = Array.from(edBlk(d,4,0));
  b[2] = fen & 0xFF; b[3] = (fen>>8)&0xFF;
  if(count !== null && count !== undefined) b[4] = edClamp(count, 0, 255, 0);
  if(counter !== null && counter !== undefined) b[10] = edClamp(counter, 0, 255, 0);
  if(fen > 0 && b[11] === 0) b[11] = 1;   // 余额 > 0 视为已使用卡
  b[13] = (b[11] === 1) ? ((b[10] + 1) & 0xFF) : b[10];   // 必须在算 b0 之前
  b[1] = (b[2] + b[3] + b[4]) & 0xFF;
  b[5] = (~b[1]) & 0xFF;
  let x = 0; for(let i=1;i<15;i++) x ^= b[i];
  b[0] = x;
  let sum = 0; for(let i=1;i<15;i++) sum += b[i];
  b[15] = (~sum) & 0xFF;
  edPut(d,4,0,new Uint8Array(b));
  edPut(d,4,2,new Uint8Array(b));   // B18 是 B16 的镜像块，必须同步
  return fen;
}

function edClearSectors(d, secs){
  for(const s of secs){
    if(!(s >= 0 && s <= 15)) throw new Error("扇区号超出 0~15：" + s);
    for(let b=0;b<3;b++) edPut(d,s,b,new Uint8Array(16));
  }
}

function edWalletRecs(d){
  const out = {};
  for(const s of [2,3]){
    const b0 = edBlk(d,s,0), b1 = edBlk(d,s,1);
    out[s] = { cash: be32(Array.from(b0),0), balance: be32(Array.from(b0),4), seq: be32(Array.from(b0),8),
               time: [b1[0],b1[1],b1[2],b1[3],b1[4],b1[5]], day: be16(Array.from(b1),9) };
  }
  return out;
}

function edFixWalletCheck(d, sector){
  const b0 = edBlk(d, sector, 0);
  const b1 = edBlk(d, sector, 1);
  const b2 = Array.from(edBlk(d, sector, 2));
  let x = 0;
  for(const b of b0) x ^= b;
  for(const b of b1) x ^= b;
  for(let i = 0; i < 9; i++) x ^= b2[i];
  b2[9] = x & 0xFF;
  edPut(d, sector, 2, new Uint8Array(b2));
}

function edWriteWallet(d, sector, rec){
  const b0 = Array.from(edBlk(d,sector,0));
  const b1 = Array.from(edBlk(d,sector,1));
  const cash = rec.cash >>> 0;
  b0[0] = (cash >>> 24) & 0xFF;
  b0[1] = (cash >>> 16) & 0xFF;
  b0[2] = (cash >>> 8) & 0xFF;
  b0[3] = cash & 0xFF;
  const bal = rec.balance >>> 0, seq = rec.seq >>> 0;
  b0[4]=(bal>>>24)&0xFF; b0[5]=(bal>>>16)&0xFF; b0[6]=(bal>>>8)&0xFF; b0[7]=bal&0xFF;
  b0[8]=(seq>>>24)&0xFF; b0[9]=(seq>>>16)&0xFF; b0[10]=(seq>>>8)&0xFF; b0[11]=seq&0xFF;
  for(let i=0;i<6;i++) b1[i] = rec.time[i];
  b1[9] = (rec.day>>8)&0xFF; b1[10] = rec.day&0xFF;
  edPut(d,sector,0,new Uint8Array(b0));
  edPut(d,sector,1,new Uint8Array(b1));
  edFixWalletCheck(d, sector);
}

function edTimeBytes(str){
  const m = String(str).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2})$/);
  if(!m) throw new Error("时间格式应为 YYYY-MM-DD HH:MM:SS");
  const y = Number(m[1]) - 2000;
  if(y < 0 || y > 255) throw new Error("年份超出范围");
  return [y, +m[2], +m[3], +m[4], +m[5], +m[6]];
}
function edDateBytes(str){
  const m = String(str).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(!m) throw new Error("日期格式应为 YYYY-MM-DD");
  return [Number(m[1]) - 2000, +m[2], +m[3]];
}

function edSetInfo(d, name, cardno, role, dateStr){
  const b0 = Array.from(edBlk(d,1,0));
  const b1 = Array.from(edBlk(d,1,1));
  if(name){
    const nb = gbkEncode(name);
    const use = nb.slice(0, 8);   // 超长直接截断到 8 字节
    for(let i=0;i<8;i++) b0[5+i] = i < use.length ? use[i] : 0x20;
  }
  if(cardno !== null && cardno !== undefined){
    const cn = edClamp(cardno, 0, 0xFFFFFF, 0);
    b0[1] = (cn>>16)&0xFF; b0[2] = (cn>>8)&0xFF; b0[3] = cn&0xFF;
  }
  if(role !== null && role !== undefined){
    b0[4] = edClamp(role, 0, 255, 0);
  }
  if(dateStr){
    const db = edDateBytes(dateStr);
    b1[0]=db[0]; b1[1]=db[1]; b1[2]=db[2];
  }
  edPut(d,1,0,new Uint8Array(b0));
  edPut(d,1,1,new Uint8Array(b1));
}

/* ---- 补全尾块：把已知密钥写进 dump 的 Trailer ---- */
function edFillTrailerKeys(bytes, k8, k9){
  const d = bytes;
  const uid = Array.from(d.slice(0,4));
  const k123 = deriveS123(uid);
  const k4 = deriveS4A(uid);
  const kFF = [0xFF,0xFF,0xFF,0xFF,0xFF,0xFF];

  const specs = [
    { s: 0, keyA: kFF, keyB: kFF, def: [0xFF,0x07,0x80,0x69] },
    { s: 1, keyA: k123, keyB: k123, def: [0xFF,0x07,0x80,0x69] },
    { s: 2, keyA: k123, keyB: k123, def: [0xFF,0x07,0x80,0x69] },
    { s: 3, keyA: k123, keyB: k123, def: [0xFF,0x07,0x80,0x69] },
    { s: 4, keyA: k4, keyB: S4B, def: [0x7F,0x07,0x88,0x69] },
  ];
  if(k8) specs.push({ s: 8, keyA: k8, keyB: xor6(k8, T2), def: [0x78,0x77,0x88,0xBB] });
  if(k9) specs.push({ s: 9, keyA: k9, keyB: xor6(k9, T2), def: [0x78,0x77,0x88,0xBB] });
  // 空闲扇区：KeyA=KeyB=FF，默认尾块 FF FF FF FF FF FF 07 80 69 FF FF FF FF FF FF
  for(const s of [5,6,7,10,11,12,13,14,15]){
    specs.push({ s, keyA: kFF, keyB: kFF, def: [0xFF,0x07,0x80,0x69] });
  }

  let filled = 0;
  for(const sp of specs){
    if(!sp.keyA || !sp.keyB) continue;
    const off = sp.s*64 + 48;
    const cur = Array.from(d.slice(off, off + 6));
    if(!cur.every(v => v === 0)) continue;           // 已有密钥，不动
    let acc = Array.from(d.slice(off + 6, off + 9));
    if(acc.every(v => v === 0)) acc = sp.def.slice(0, 3);
    const gpb = d[off + 9] || sp.def[3];
    d.set([...sp.keyA, ...acc, gpb, ...sp.keyB], off);
    filled++;
  }
  return filled;
}

/* ---- 载入 / 填写表单 ---- */
function edLoad(bytes, name){
  if(bytes.length < 1024) throw new Error("需要 1024 字节，当前 " + bytes.length);
  const k8in = document.getElementById("k8").value.replace(/[^0-9a-fA-F]/g, "");
  const k9in = document.getElementById("k9").value.replace(/[^0-9a-fA-F]/g, "");
  let k8 = k8in.length === 12 ? fromHex(k8in) : null;
  let k9 = k9in.length === 12 ? fromHex(k9in) : null;
  if(!k8 && k9) k8 = xor6(k9, T1);
  if(!k9 && k8) k9 = xor6(k8, T1);

  editOriginal = new Uint8Array(bytes.slice(0,1024));
  const filledTrailers = edFillTrailerKeys(editOriginal, k8, k9);
  editBase = new Uint8Array(editOriginal);
  editOverrides.clear();
  editBytes = new Uint8Array(editBase);
  if(filledTrailers > 0 && (k8 || k9)){
    setTimeout(()=> edMsg("已用读卡页的 S8/S9 密钥补全 " + filledTrailers + " 个尾块"), 0);
  }
  editSourceName = name || "card.dump";
  document.getElementById("editStatus").textContent = "已载入：" + editSourceName;
  const baseName = String(editSourceName).replace(/\.(dump|bin|dat)$/i, "");
  document.getElementById("e_filename").value = baseName + "_edited.dump";
  document.getElementById("editForm").style.display = "";
  document.getElementById("editHex").value = "";
  edFillForm(parseCard(Array.from(editBase)));
  document.getElementById("btnEditDownload").disabled = true;
  edMsg("");
  render(document.getElementById("result3"), parseCard(Array.from(editBase)), {compact:true});
  renderHexView();
}

function edFillForm(r){
  const w = r.wallet.current;
  const older = r.wallet.older;
  const setV = (id, v) => { document.getElementById(id).value = v; };
  setV("e_w1", r.w1 ? (r.w1.balance/100).toFixed(2) : "");
  setV("e_w2", (r.w2.balance/100).toFixed(2));
  setV("e_w2count", r.w2.b4);
  setV("e_w2counter", r.w2.b10.toString(16).toUpperCase().padStart(2,"0"));
  setV("e_clear", "");
  setV("e_spend", "");
  setV("e_topup", "");
  setV("e_bal", (older.balance/10).toFixed(1));
  setV("e_cash", (older.cash/10).toFixed(1));
  setV("e_day", (older.dayTotal/10).toFixed(1));
  setV("e_time", older.time);
  setV("e_seq", older.seq);
  setV("e_name", r.info.name || "");
  setV("e_cardno", r.info.cardno);
  setV("e_role", "0x" + r.info.role.toString(16).toUpperCase().padStart(2,"0"));
  setV("e_date", r.info.openDate);
  document.getElementById("e_sector").value = "older";
}

/* ---- 应用修改 ---- */

/* 把表单里的“绝对字段”写进 d（水控、钱包记录、卡面）；不包含消费/充值/清空 */
function edApplyFormFields(d){
  const w1v = document.getElementById("e_w1").value.trim();
  if(w1v !== "") edWater1(d, w1v);

  const w2v = document.getElementById("e_w2").value.trim();
  if(w2v !== ""){
    const cnt = document.getElementById("e_w2count").value.trim();
    const ctr = document.getElementById("e_w2counter").value.trim();
    edWater2(d, w2v,
      cnt === "" ? null : parseInt(cnt,10),
      ctr === "" ? null : parseInt(ctr,16));
  }

  const recs = edWalletRecs(d);
  const newest = recs[2].seq > recs[3].seq ? 2 : 3;
  const sel = document.getElementById("e_sector").value;
  const sector = sel === "older" ? (newest === 2 ? 3 : 2) : (sel === "newest" ? newest : Number(sel));
  const rec = Object.assign({}, recs[sector]);
  const bal = document.getElementById("e_bal").value.trim();
  const cash = document.getElementById("e_cash").value.trim();
  const day = document.getElementById("e_day").value.trim();
  const timev = document.getElementById("e_time").value.trim();
  const seqv = document.getElementById("e_seq").value.trim();
  if(bal !== "") rec.balance = edClamp(Number(bal) * 10, 0, 0xFFFFFFFF, rec.balance);
  if(cash !== "") rec.cash = edClamp(Number(cash) * 10, 0, 0xFFFFFFFF, rec.cash);
  if(day !== "") rec.day = edClamp(Number(day) * 10, 0, 0xFFFF, rec.day);
  if(timev !== "") rec.time = edTimeBytes(timev);
  if(seqv !== "") rec.seq = edClamp(seqv, 0, 0xFFFFFFFF, rec.seq);
  edWriteWallet(d, sector, rec);

  const name = document.getElementById("e_name").value.trim();
  const cardno = document.getElementById("e_cardno").value.trim();
  const role = document.getElementById("e_role").value.trim();
  const datev = document.getElementById("e_date").value.trim();
  if(name || cardno || role || datev){
    edSetInfo(d,
      name || null,
      cardno === "" ? null : parseInt(cardno,10),
      role === "" ? null : Number(role.toLowerCase().startsWith("0x") ? parseInt(role,16) : parseInt(role,10)),
      datev || null);
  }
}

/* 基于初始 dump 重建预览：初始数据 → 表单字段 → 十六进制块覆盖 */
function edRebuildPreview(){
  const d = new Uint8Array(editBase);
  edApplyFormFields(d);
  for(const [blk, data] of editOverrides) d.set(data, blk*16);
  edFixWalletCheck(d, 2);
  edFixWalletCheck(d, 3);
  return d;
}

/* 一次性动作：模拟消费/充值、清空扇区（只在点“保存修改”时执行） */
function edApplyActions(d){
  const changes = [];
  const spend = document.getElementById("e_spend").value.trim();
  const topup = document.getElementById("e_topup").value.trim();
  if(spend !== "" && topup !== "") throw new Error("消费和充值不能同时填");
  if(spend !== "" || topup !== ""){
    const recs = edWalletRecs(d);
    const newest = recs[2].seq > recs[3].seq ? 2 : 3;
    const target = newest === 2 ? 3 : 2;
    const rec = Object.assign({}, recs[newest]);
    const delta = edClamp(Number(spend !== "" ? spend : topup) * 10, 0, 0xFFFFFFFF, 0);
    if(spend !== ""){
      rec.balance = Math.max(0, rec.balance - delta);
      rec.day = edClamp(rec.day + delta, 0, 0xFFFF, rec.day);
    }else{
      rec.balance = edClamp(rec.balance + delta, 0, 0xFFFFFFFF, rec.balance);
    }
    rec.seq = Math.max(recs[2].seq, recs[3].seq) + 1;
    const tv = document.getElementById("e_time").value.trim();
    rec.time = tv !== "" ? edTimeBytes(tv) : edTimeBytes(new Date().toISOString().slice(0,19).replace("T"," "));
    edWriteWallet(d, target, rec);
    changes.push(spend !== "" ? ("消费 " + spend + " 元") : ("充值 " + topup + " 元"));
  }

  const clear = document.getElementById("e_clear").value.trim();
  if(clear){
    const secs = clear.split(/[,，\s]+/).filter(x => x !== "").map(x => parseInt(x,10));
    if(secs.some(x => isNaN(x))) throw new Error("清空扇区格式：2,3");
    edClearSectors(d, secs);
    changes.push("清空扇区 " + secs.join(","));
  }
  return changes;
}

function edApply(silent){
  if(!editBytes){ if(!silent) edMsg("请先载入 dump", "err"); return; }
  try{
    let d = edRebuildPreview();

    // 一次性动作也参与预览；因为每次都从初始 dump 重建，所以不会叠加
    let changes = [];
    try{ changes = edApplyActions(d); }catch(err){ if(!silent) throw err; }

    if(silent){
      // 实时同步：只更新预览，不允许下载
      editBytes = d;
      render(document.getElementById("result3"), parseCard(Array.from(d)), {compact:true});
      renderHexView();
      document.getElementById("btnEditDownload").disabled = true;
      return;
    }

    // 保存：把当前预览结果固定下来
    editBytes = d;
    editBase = new Uint8Array(d);        // 保存后的状态成为新基线
    editOverrides.clear();
    render(document.getElementById("result3"), parseCard(Array.from(d)), {compact:true});
    renderHexView();
    edFillForm(parseCard(Array.from(d))); // 会清空消费/充值/清空扇区输入
    document.getElementById("btnEditDownload").disabled = false;
    edMsg(changes.length ? ("已保存：" + changes.join("、") + "，可以下载") : "已保存修改，可以下载", "ok");
  }catch(e){
    if(!silent) edMsg("错误：" + e.message, "err");
  }
}

/* ---- 事件 ---- */
document.getElementById("editFile").addEventListener("change", async ev => {
  const f = ev.target.files[0]; if(!f) return;
  try{
    const buf = new Uint8Array(await f.arrayBuffer());
    edLoad(buf, f.name);
  }catch(e){ edMsg("载入失败：" + e.message, "err"); }
  ev.target.value = "";
});

document.getElementById("btnEditLoadHex").addEventListener("click", () => {
  try{
    const bytes = new Uint8Array(fromHex(document.getElementById("editHex").value));
    edLoad(bytes, "hex.dump");
  }catch(e){ edMsg("载入失败：" + e.message, "err"); }
});

document.getElementById("btnEditFromCard").addEventListener("click", () => {
  if(!lastReadDump){ edMsg("还没有从读卡器读到卡", "err"); return; }
  edLoad(lastReadDump, "读卡器.dump");
});

document.getElementById("btnEditApply").addEventListener("click", () => edApply());
document.getElementById("btnEditReset").addEventListener("click", () => {
  if(!editBase){ edMsg("请先载入 dump", "err"); return; }
  editBase = new Uint8Array(editOriginal);
  editOverrides.clear();
  editBytes = new Uint8Array(editBase);
  edFillForm(parseCard(Array.from(editBase)));
  render(document.getElementById("result3"), parseCard(Array.from(editBase)), {compact:true});
  document.getElementById("btnEditDownload").disabled = true;
  renderHexView();
  edMsg("已还原到载入状态");
});

/* ---- 表单改动即时同步到 editBytes / 右侧 hex ---- */
let autoSyncTimer = null;
function scheduleAutoSync(){
  if(!editBytes) return;
  clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(() => { edApply(true); }, 180);
}

const editFormEl = document.getElementById("editForm");
if(editFormEl){
  editFormEl.addEventListener("change", scheduleAutoSync);
  editFormEl.addEventListener("input", ev => {
    if(ev.target && ev.target.matches("input,select,textarea")) scheduleAutoSync();
  });
}

function edTimeStr(t){
  const p = n => String(n).padStart(2,"0");
  return `20${p(t[0])}-${p(t[1])}-${p(t[2])} ${p(t[3])}:${p(t[4])}:${p(t[5])}`;
}

document.getElementById("e_sector").addEventListener("change", () => {
  if(!editBase) return;
  const d = new Uint8Array(editBase);
  for(const [blk, data] of editOverrides) d.set(data, blk*16);
  const recs = edWalletRecs(d);
  const newest = recs[2].seq > recs[3].seq ? 2 : 3;
  const v = document.getElementById("e_sector").value;
  const sector = v === "older" ? (newest === 2 ? 3 : 2) : v === "newest" ? newest : Number(v);
  const rec = recs[sector];
  document.getElementById("e_bal").value = (rec.balance/10).toFixed(1);
  document.getElementById("e_cash").value = (rec.cash/10).toFixed(1);
  document.getElementById("e_day").value = (rec.day/10).toFixed(1);
  document.getElementById("e_time").value = edTimeStr(rec.time);
  document.getElementById("e_seq").value = rec.seq;
  scheduleAutoSync();
});

document.getElementById("btnEditDownload").addEventListener("click", () => {
  if(!editBytes){ edMsg("请先生成", "err"); return; }
  let fileName = document.getElementById("e_filename").value.trim();
  if(!fileName) fileName = "out.dump";
  if(!/\.(dump|bin)$/i.test(fileName)) fileName += ".dump";
  const blob = new Blob([editBytes], {type:"application/octet-stream"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  edMsg("已下载：" + a.download, "ok");
});


/* ================= 十六进制视图（右侧，两列，点击块编辑） ================= */
const SECTOR_HINTS = ["UID","卡面","钱包 A","钱包 B","水控2","","","","水控1关联","水控1","","","","","",""];

function renderHexView(){
  const el = document.getElementById("hexView");
  if(!el) return;
  if(!editBytes){
    el.innerHTML = '<div class="hex-empty">载入 dump 后显示</div>';
    return;
  }
  let h = '<div class="hex-grid">';
  for(let s = 0; s < 16; s++){
    let rows = "";
    for(let b = 0; b < 4; b++){
      const off = s*64 + b*16;
      const data = editBytes.slice(off, off + 16);
      const base = editOriginal ? editOriginal.slice(off, off + 16) : null;
      const empty = !Array.from(data).some(v => v !== 0);
      let changedAny = false;
      let spans = "";
      for(let i = 0; i < 16; i++){
        const changed = !!base && data[i] !== base[i];
        if(changed) changedAny = true;
        spans += `<span class="hb${changed ? " chg" : ""}">${data[i].toString(16).toUpperCase().padStart(2,"0")}</span>`;
        if(i % 4 === 3 && i !== 15) spans += " ";
      }
      rows += `<div class="hex-block${empty ? " empty" : ""}${changedAny ? " chg" : ""}" data-block="${s*4+b}"><span class="hex-block-name">B${b}</span><code class="hex-bytes">${spans}</code></div>`;
    }
    h += `<div class="hex-sector"><div class="hex-sector-head"><span>Sector ${s}</span><span>${SECTOR_HINTS[s] || ""}</span></div>${rows}</div>`;
  }
  h += "</div>";
  el.innerHTML = h;
}

/* 同一时间只允许一行处于编辑状态 */
function beginHexEdit(absBlock, rowEl){
  if(!editBytes) return;
  if(document.querySelector("#hexView .hex-input")) return;
  const data = editBytes.slice(absBlock*16, absBlock*16 + 16);
  const hex = Array.from(data).map(v => v.toString(16).toUpperCase().padStart(2,"0")).join(" ");
  const sectorEl = rowEl.closest(".hex-sector");
  if(sectorEl) sectorEl.classList.add("editing");
  rowEl.classList.add("editing");
  rowEl.innerHTML = `<span class="hex-block-name">B${absBlock % 4}</span>
    <input class="hex-input" maxlength="48" value="${hex}" spellcheck="false" autocomplete="off">
    <button class="hex-save">保存</button>
    <button class="hex-cancel ghost">取消</button>`;
  const input = rowEl.querySelector(".hex-input");
  input.focus();
  input.select();
  rowEl.querySelector(".hex-save").addEventListener("click", ev => {
    ev.stopPropagation();
    commitHexEdit(absBlock, input.value);
  });
  rowEl.querySelector(".hex-cancel").addEventListener("click", ev => {
    ev.stopPropagation();
    renderHexView();
  });
  input.addEventListener("keydown", ev => {
    if(ev.key === "Enter") commitHexEdit(absBlock, input.value);
    if(ev.key === "Escape") renderHexView();
  });
  input.addEventListener("click", ev => ev.stopPropagation());
}

function commitHexEdit(absBlock, str){
  if(!editBytes) return;
  const hex = String(str).replace(/[^0-9a-fA-F]/g, "");
  if(hex.length !== 32){
    edMsg("需要 32 位 hex", "err");
    return;
  }
  editOverrides.set(absBlock, new Uint8Array(fromHex(hex)));
  const d = edRebuildPreview();
  editBytes = d;
  const r = parseCard(Array.from(d));
  edFillForm(r);
  render(document.getElementById("result3"), r, {compact:true});
  document.getElementById("btnEditDownload").disabled = true;
  renderHexView();
  edMsg("已修改 B" + absBlock + "（未保存）", "warn");
}

(function bindHexView(){
  const view = document.getElementById("hexView");
  if(!view) return;
  view.addEventListener("click", ev => {
    const row = ev.target.closest(".hex-block");
    if(!row || row.querySelector(".hex-input")) return;
    beginHexEdit(Number(row.dataset.block), row);
  });
})();
