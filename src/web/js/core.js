/* 核心：常量、密钥推导、dump 解析、结果渲染 */
/* ================= 公共：密钥推导 / 解析 ================= */
const S4B = [0xA2,0x02,0x0B,0xC0,0x71,0x8D];
const T1 = [0x00,0x01,0x20,0x00,0x00,0x04];   // S9 = S8 ^ T1
const T2 = [0x60,0x84,0x2D,0x00,0x00,0x0C];   // KeyB = KeyA ^ T2

function deriveS123(uid){
  const [u0,u1,u2,u3]=uid;
  return [u1^0x1B, u3^0x93, u2^0x24, u3^0xEA, u1^0x26, u0^0x89];
}
function deriveS4A(uid){
  return [0x04, ...uid.map(b=>b^0xFF), 0x81];
}
function xor6(a,b){ return a.map((v,i)=>v^b[i]); }
function toHex(arr){ return Array.from(arr).map(b=>b.toString(16).toUpperCase().padStart(2,"0")).join(" "); }
function toHexStr(arr){ return Array.from(arr).map(b=>b.toString(16).toUpperCase().padStart(2,"0")).join(""); }
function fromHex(str){
  const s = String(str).replace(/[^0-9a-fA-F]/g,"");
  const out=[]; for(let i=0;i+1<s.length;i+=2) out.push(parseInt(s.substr(i,2),16));
  return out;
}
function crc16ccitt(bytes){
  let crc=0, poly=0x1021;
  for(const b of bytes){
    crc ^= (b<<8);
    for(let i=0;i<8;i++) crc = (crc & 0x8000) ? ((crc<<1)^poly)&0xFFFF : (crc<<1)&0xFFFF;
  }
  return crc & 0xFFFF;
}
function be16(b,i){ return (b[i]<<8)|b[i+1]; }
function le16(b,i){ return (b[i+1]<<8)|b[i]; }
function be32(b,i){ return ((b[i]<<24)>>>0)+(b[i+1]<<16)+(b[i+2]<<8)+b[i+3]; }
function hhmmss(b){
  const p=n=>String(n).padStart(2,"0");
  return `20${p(b[0])}-${p(b[1])}-${p(b[2])} ${p(b[3])}:${p(b[4])}:${p(b[5])}`;
}

/* 解析 1024 字节 dump */
function parseCard(d){
  const blk = (s,b)=> d.slice(s*64+b*16, s*64+b*16+16);
  const uid = d.slice(0,4);
  const r = { uid, info:{}, wallet:{}, w1:null, w2:null, keys:{} };

  // Sector 1
  const b40 = blk(1,0), b41 = blk(1,1), b42 = blk(1,2);
  r.info.flag = b40[0];
  r.info.cardno = (b40[1]<<16)|(b40[2]<<8)|b40[3];
  r.info.role   = b40[4];
  r.info.name = "";
  try{
    r.info.name = new TextDecoder("gbk").decode(new Uint8Array(b40.slice(5,11))).replace(/\0/g,"").trim();
  }catch(e){}
  r.info.openDate = `20${String(b41[0]).padStart(2,"0")}-${String(b41[1]).padStart(2,"0")}-${String(b41[2]).padStart(2,"0")}`;
  r.info.state = b42[0];

  // Sector 2 / 3 钱包
  for(const s of [2,3]){
    const w0 = blk(s,0), w1 = blk(s,1);
    r.wallet[s] = {
      cash: be32(w0, 0),
      balance: be32(w0,4),
      seq: be32(w0,8),
      time: hhmmss(w1),
      dayTotal: be16(w1,9),
    };
  }
  const newer = (r.wallet[2].seq > r.wallet[3].seq) ? 2 : 3;
  r.wallet.newerSector = newer;
  r.wallet.current = r.wallet[newer];
  r.wallet.older = r.wallet[newer===2?3:2];
  r.wallet.lastAmount = r.wallet.older.balance - r.wallet.current.balance;

  // Sector 4 水控2
  const w2 = blk(4,0);
  const t0=w2[0], t1=w2[1], t5=w2[5], t10=w2[10], t13=w2[13], t15=w2[15];
  let xx=0; for(let i=1;i<15;i++) xx^=w2[i];
  const sm=(~(w2.slice(1,15).reduce((a,b)=>a+b,0)))&0xFF;
  r.w2Empty = w2.every(v=>v===0);
  r.w2 = {
    raw: w2,
    balance: le16(w2,2),
    b4: w2[4],
    b10: t10, b11: w2[11], b13: t13,
    ok: (t1===((w2[2]+w2[3]+w2[4])&0xFF)) && (t5===((~t1)&0xFF)) && (t0===xx) && (t15===sm),
  };

  // Sector 9 水控1
  const b37 = blk(9,1);
  if(b37[0]===0x10 && b37[1]===0xAC && b37[2]===0x0C && b37[3]===0xAF){
    const bal = be16(b37,4), crc = be16(b37,6);
    r.w1 = { raw:b37, balance: bal, crc, calc: crc16ccitt(b37.slice(4,6)) ^ 0x20F5,
             ok: crc === (crc16ccitt(b37.slice(4,6)) ^ 0x20F5),
             mirror: toHexStr(blk(9,2)) === toHexStr(b37) };
  }else{
    const blank = blk(9,0).every(v=>v===0) && b37.every(v=>v===0) && blk(9,2).every(v=>v===0);
    r.w1Reason = blank ? "empty" : "bad";
  }

  // 密钥
  const s1k = deriveS123(Array.from(uid));
  r.keys.s123 = s1k;
  r.keys.s4a = deriveS4A(Array.from(uid));
  r.keys.s4b = S4B;
  return r;
}

/* 复制文本（密钥等） */
function copyText(text, btn){
  const done = () => {
    if(!btn) return;
    const old = btn.textContent;
    btn.textContent = "已复制";
    btn.classList.add("copied");
    setTimeout(() => {
      btn.textContent = old;
      btn.classList.remove("copied");
    }, 1200);
  };
  const fallback = () => {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch(e) {}
    ta.remove();
  };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done).catch(fallback);
  }else{
    fallback();
  }
}

document.addEventListener("click", e => {
  const btn = e.target.closest("[data-copy]");
  if(!btn) return;
  e.preventDefault();
  copyText(btn.getAttribute("data-copy"), btn);
});

/* 渲染结果 */
function render(el, r, opts){
  const jiao = v => (v/10).toFixed(1) + " 元";
  const compact = !!(opts && opts.compact);
  const w = r.wallet.current, o = r.wallet.older;
  const total = w.balance + w.cash;
  const roleTxt = r.info.role===0x09 ? "24级" : r.info.role===0x0A ? "25级" : r.info.role===0x0B ? "26级" : "0x"+r.info.role.toString(16).toUpperCase();
  const hex2 = v => v.toString(16).toUpperCase().padStart(2,"0");
  const chip = (text, cls) => `<span class="chip${cls ? " chip-"+cls : ""}">${text}</span>`;
  const keyRow = (name, arr) => {
    const hex = toHexStr(arr);
    return `<div class="key-row"><span class="key-name">${name}</span><code class="key-val">${hex}</code><button class="copy-btn" data-copy="${hex}">复制</button></div>`;
  };

  let h = "";

  /* ---------- 概览 ---------- */
  h += `<div class="result-panel">
    <div class="result-head">
      <div class="identity">
        <div class="identity-name">${r.info.name || "(未解析姓名)"}</div>
        <div class="identity-meta">卡号 ${r.info.cardno} · ${roleTxt}</div>
      </div>
      <div class="uid-block">
        <div class="uid-label">UID</div>
        <div class="uid">${toHex(r.uid)}</div>
      </div>
    </div>
    <div class="result-fields">
      <div class="result-field"><span class="k">开卡日期</span><span class="v">${r.info.openDate}</span></div>
      <div class="result-field"><span class="k">状态字节</span><span class="v mono">${hex2(r.info.state)}</span></div>
      <div class="result-field"><span class="k">卡类型</span><span class="v mono">0x${hex2(r.info.flag)}</span></div>
      <div class="result-field"><span class="k">最新记录</span><span class="v">S${r.wallet.newerSector} · 序号 ${w.seq}</span></div>
    </div>
    <div class="wallet-note">钱包更新于 ${w.time} · 当日累计 ${jiao(w.dayTotal)}</div>
  </div>`;

  /* ---------- 指标 ---------- */
  h += `<div class="metrics">
    <div class="metric">
      <div class="metric-label">消费钱包（卡机显示）${chip("S"+r.wallet.newerSector, "")}</div>
      <div class="metric-value">${(total/10).toFixed(2)}<span class="unit">元</span></div>
      <div class="metric-sub">主余额 ${jiao(w.balance)} · 现金 ${jiao(w.cash)}</div>
    </div>
    <div class="metric">
      <div class="metric-label">水控2（Sector 4）${r.w2Empty ? chip("未初始化","") : (r.w2.ok ? chip("校验通过","ok") : chip("校验失败","err"))}</div>
      <div class="metric-value">${(r.w2.balance/100).toFixed(2)}<span class="unit">元</span></div>
      <div class="metric-sub" title="b4 交易次数；b10 交易计数；b11 0=初始/1=已使用；b13 下笔计数">b4 ${r.w2.b4} · b10 0x${hex2(r.w2.b10)} · b11 ${r.w2.b11} · b13 0x${hex2(r.w2.b13)}</div>
    </div>
    <div class="metric">
      <div class="metric-label">水控1（Sector 9）${r.w1 ? (r.w1.ok ? chip("CRC 通过","ok") : chip("CRC 失败","err")) : chip("未读取","")}</div>
      <div class="metric-value">${r.w1 ? (r.w1.balance/100).toFixed(2) : "—"}${r.w1 ? '<span class="unit">元</span>' : ""}</div>
      <div class="metric-sub" title="CRC 存储值 / 计算值；B37 与 B38 为镜像块">${r.w1 ? "CRC " + hex2((r.w1.crc>>8)&0xFF) + " " + hex2(r.w1.crc&0xFF) + " / " + hex2((r.w1.calc>>8)&0xFF) + " " + hex2(r.w1.calc&0xFF) + " · B37 " + (r.w1.mirror ? "=" : "≠") + " B38" : "需要 S8 / S9 密钥"}</div>
    </div>
  </div>`;

  /* ---------- 交易记录 + 密钥（并排） ---------- */
  h += `<div class="result-cols single">`;
  h += `<div class="panel">
    <div class="panel-head"><h2>最近两笔交易</h2><span class="hint">消费 ${(r.wallet.lastAmount/10).toFixed(1)} 元</span></div>
    <div class="tw"><table>
      <tr><th>记录</th><th>时间</th><th>余额</th><th>现金</th><th>当日累计</th><th>序号 B</th></tr>
      <tr><td>S${r.wallet.newerSector}（新）</td><td class="mono">${w.time}</td><td>${jiao(w.balance)}</td><td>${jiao(w.cash)}</td><td>${jiao(w.dayTotal)}</td><td class="mono">${w.seq}</td></tr>
      <tr><td>S${r.wallet.newerSector===2?3:2}（旧）</td><td class="mono">${o.time}</td><td>${jiao(o.balance)}</td><td>${jiao(o.cash)}</td><td>${jiao(o.dayTotal)}</td><td class="mono">${o.seq}</td></tr>
    </table></div>
  </div>`;

  /* ---------- 密钥：渲染到页面上方的固定面板 ---------- */
  if(!compact){
    const keysEl = document.getElementById("uidKeys");
    if(keysEl){
      keysEl.innerHTML =
        keyRow("KeyA · Sector 1–3", r.keys.s123) +
        keyRow("KeyA · Sector 4", r.keys.s4a) +
        keyRow("KeyB · Sector 4", r.keys.s4b);
    }
  }

  h += `</div>`;

  el.innerHTML = h;
}
