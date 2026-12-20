/* 串口交互：连接/读卡/诊断/停止 */
/* ================= 交互 ================= */
let port = null, pn = null, busy = false, stopFlag = false, BUSY = false;

/* 合成尾块：KeyA + 访问位(从卡里读) + GPB + KeyB；读不到访问位时用默认值 */
function makeTrailer(keyA, keyB, tr, defAcc){
  let acc;
  if(tr && tr.length === 16 && !(tr[6] === 0 && tr[7] === 0 && tr[8] === 0)){
    acc = Array.from(tr.slice(6, 10));
  }else{
    acc = defAcc.slice();
  }
  return [...keyA, ...acc, ...keyB];
}


function setConnState(text, cls){
  const el = document.getElementById("connState");
  if(el) el.textContent = text;
  const dot = document.getElementById("connDot");
  if(dot){
    dot.className = "dot" + (cls === "ok" ? " dot-ok" : cls === "err" ? " dot-err" : "");
  }
}

async function forceReleaseAll(){
  try{
    const ps = await navigator.serial.getPorts();
    for(const sp of ps){ try{ await sp.close(); }catch(e){} }
    return ps.length;
  }catch(e){ return 0; }
}

async function disconnect(){
  try{ if(pn) await pn.close(); }catch(e){}
  pn = null;
  if(port){ try{ await port.close(); }catch(e){} }
  port = null;
  document.getElementById("btnRead").disabled = true;
  document.getElementById("btnStop").disabled = true;
  setConnState("未连接", "muted");
}

async function pickPort(){
  const filters = [
    {usbVendorId:0x1A86}, {usbVendorId:0x10C4}, {usbVendorId:0x0403}, {usbVendorId:0x067B},
  ];
  try{ return await navigator.serial.requestPort({filters}); }
  catch(e){
    log("未找到常见 USB 串口芯片，改为显示全部串口");
    return await navigator.serial.requestPort();
  }
}

async function connectPort(p){
  port = p;
  const info = p.getInfo ? p.getInfo() : {};
  log(`端口 VID=0x${(info.usbVendorId||0).toString(16).toUpperCase()} PID=0x${(info.usbProductId||0).toString(16).toUpperCase()}`);

  const auto = document.getElementById("autoBaud").checked;
  const bauds = auto
    ? [115200, 9600, 38400, 57600, 19200, 230400]
    : [parseInt(document.getElementById("baud").value,10)];

  async function attempt(b, sig, wake){
    let inst = null;
    try{
      inst = await openPn(p, b, {dtr:sig.dtr, rts:sig.rts, wake:wake});
      let fw = null;
      for(let k=0;k<2 && !fw;k++){
        try{ fw = await inst.cmd([0x02], 800); }catch(e){ await new Promise(r=>setTimeout(r,120)); }
      }
      if(!fw) throw new Error("无响应");
      log(`成功：baud=${b} DTR=${sig.dtr} RTS=${sig.rts} wake=${wake} 固件 ` + fw.map(x=>x.toString(16).padStart(2,"0")).join(" "));
      await inst.cmd([0x14,0x01,0x14,0x01], 1200).catch(()=>{});
      pn = inst; port = p;
      setConnState(`已连接 @${b}`, "ok");
      return true;
    }catch(e){
      try{ if(inst) await inst.close(); }catch(_){}
      return false;
    }
  }

  let ok = false;
  outer1:
  for(const wake of [false, true, "slow"]){
    for(const b of bauds){
      if(await attempt(b, {dtr:true, rts:true}, wake)){ ok = true; break outer1; }
    }
    log(`唤醒方式 ${wake}: 未成功`);
  }
  if(!ok){
    const sigs = [{dtr:true,rts:false},{dtr:false,rts:true},{dtr:false,rts:false}];
    outer2:
    for(const sig of sigs){
      for(const b of [115200, 9600]){
        for(const wake of [false, true]){
          if(await attempt(b, sig, wake)){ ok = true; break outer2; }
        }
      }
    }
  }

  if(ok) return true;

  setConnState("连接失败", "err");
  try{ await p.close(); }catch(e){}
  port = null; pn = null;
  log("所有组合无响应。可先运行 C:\\工具Tools\\PCR532\\nfc-bin\\nfc-list.exe 复位读卡器，再回来连接");
  return false;
}

document.getElementById("btnConnect").addEventListener("click", async () => {
  if(!("serial" in navigator)){ log("此浏览器不支持 Web Serial（请用桌面 Chrome/Edge）"); return; }
  if(BUSY){ log("有操作正在进行，请稍等"); return; }
  BUSY = true;
  try{
    await disconnect();
    await forceReleaseAll();
    let p;
    try{ p = await pickPort(); }catch(e){ log("未选择端口: " + e.message); return; }
    const ok = await connectPort(p);
    if(ok) document.getElementById("btnRead").disabled = false;
  }catch(e){ log("连接异常: " + e.message); }
  finally{ BUSY = false; }
});

/* ---- 打开页面自动连接（只用已授权串口，不弹选择框） ---- */
const autoConnectEl = document.getElementById("autoConnect");
if(autoConnectEl){
  const saved = localStorage.getItem("tyyz_auto_connect");
  if(saved !== null) autoConnectEl.checked = saved === "1";
  autoConnectEl.addEventListener("change", () => {
    localStorage.setItem("tyyz_auto_connect", autoConnectEl.checked ? "1" : "0");
  });
}

async function autoConnect(){
  if(!autoConnectEl || !autoConnectEl.checked) return;
  if(!("serial" in navigator)) return;
  if(BUSY) return;
  try{
    const ports = await navigator.serial.getPorts();
    if(!ports.length){
      log("自动连接：没有已授权的串口，点一次「连接读卡器」授权后，下次打开会自动连接");
      return;
    }
    BUSY = true;
    try{
      await forceReleaseAll();
      const ok = await connectPort(ports[0]);
      if(ok) document.getElementById("btnRead").disabled = false;
    }finally{ BUSY = false; }
  }catch(e){
    log("自动连接失败：" + e.message);
  }
}

setTimeout(autoConnect, 700);

document.getElementById("btnDisconnect").addEventListener("click", async () => {
  await disconnect();
  log("已断开并释放串口");
});

document.getElementById("btnReset").addEventListener("click", async () => {
  try{
    if(pn){ try{ await pn.close(); }catch(e){} }
    pn = null;
    if(port){ try{ await port.close(); }catch(e){} }
    port = null;
    const n = await forceReleaseAll();
    log("已强制释放所有已授权串口（共 " + n + " 个）");
  }catch(e){ log("重置失败: " + e.message); }
  document.getElementById("btnRead").disabled = true;
  setConnState("未连接", "muted");
});

document.getElementById("btnDiag").addEventListener("click", async () => {
  if(!("serial" in navigator)){ log("此浏览器不支持 Web Serial"); return; }
  if(BUSY){ log("有操作正在进行，请稍等"); return; }
  BUSY = true;
  try{
    await disconnect();
    await forceReleaseAll();
    let p;
    try{ p = await pickPort(); }catch(e){ log("未选择端口"); return; }
    log("诊断开始：波特率 × 唤醒方式（DTR/RTS 全 True）");
    const bauds = [115200, 9600, 38400, 57600, 19200, 230400];
    let best = null;
    outer3:
    for(const wake of [false, true, "slow"]){
      for(const b of bauds){
        const raw = await probeRaw(p, b, {dtr:true, rts:true, wake:wake}, 500);
        if(raw.length){
          const hex = raw.map(x=>x.toString(16).toUpperCase().padStart(2,"0")).join(" ");
          log(`有响应！baud=${b} wake=${wake} → ${hex.slice(0,200)}`);
          best = {b:b, wake:wake};
          break outer3;
        }
      }
      log(`唤醒方式 ${wake}: 全部波特率无响应`);
    }
    if(!best) log("所有组合 0 字节。先跑 nfc-bin\\nfc-list.exe 复位读卡器；若它也失败，需断电重试");
    else log(`建议：baud=${best.b} wake=${best.wake}（连接会自动尝试）`);
    try{ await p.close(); }catch(e){}
    port = null; pn = null;
    setConnState("未连接", "muted");
  }catch(e){ log("诊断异常: " + e.message); }
  finally{ BUSY = false; }
});

async function probeRaw(p, baud, opts, ms){
  let inst = null; const raw = [];
  try{
    inst = await openPn(p, baud, opts);
    for(let k=0;k<3;k++){ await inst.writeBytes(buildFrame([0x02])); await new Promise(r=>setTimeout(r,250)); }
    const deadline = Date.now()+ms;
    while(Date.now()<deadline){
      const r = await inst._chunk(60);
      if(r && r.value) for(const x of r.value) raw.push(x);
    }
  }catch(e){}
  finally{ try{ if(inst) await inst.close(); }catch(e){} }
  return raw;
}

document.getElementById("btnStop").addEventListener("click", () => { stopFlag = true; });

document.getElementById("btnRead").addEventListener("click", async () => {
  if(busy) return;
  busy = true; stopFlag = false;
  const btn = document.getElementById("btnRead");
  btn.disabled = true; document.getElementById("btnStop").disabled = false;
  try{
    let card = null;
    for(let i=0;i<20 && !stopFlag;i++){
      try{ card = await listPassive(pn); }catch(e){ card = null; }
      if(card) break;
      await new Promise(r=>setTimeout(r,250));
    }
    if(!card){ log("未找到卡片"); return; }
    log("发现卡片 UID=" + toHex(card.uid) + " SAK=" + (card.sak||0).toString(16).toUpperCase());

    const uid = card.uid;
    const tg = card.tg || 1;
    const blocks = {};

    // Sector 0（读全 3 个数据块 + 尾块）
    try{
      const kFF = [0xFF,0xFF,0xFF,0xFF,0xFF,0xFF];
      await authKeyA(pn, tg, 0, kFF, uid);
      const b0 = await readBlock(pn, tg, 0);
      let b1 = new Uint8Array(16), b2 = new Uint8Array(16);
      try{ b1 = await readBlock(pn, tg, 1); }catch(e){}
      try{ b2 = await readBlock(pn, tg, 2); }catch(e){}
      let tr = null; try{ tr = await readBlock(pn, tg, 3); }catch(e){}
      blocks[0] = [b0, b1, b2, makeTrailer(kFF, kFF, tr, [0xFF,0x07,0x80,0x69])];
      log("Sector 0 读取成功（含尾块）");
    }catch(e){ log("Sector 0 读取失败: " + e.message); }

    // Sector 1-3
    const k123 = deriveS123(uid);
    for(const s of [1,2,3]){
      if(!await authKeyA(pn, tg, s*4, k123, uid)) throw new Error(`Sector ${s} 认证失败`);
      const arr = [];
      for(let b=0;b<3;b++) arr.push(await readBlock(pn, tg, s*4+b));
      let tr = null; try{ tr = await readBlock(pn, tg, s*4+3); }catch(e){}
      arr.push(makeTrailer(k123, k123, tr, [0xFF,0x07,0x80,0x69]));
      blocks[s] = arr;
      log(`Sector ${s} 读取成功（含尾块）`);
    }

    // Sector 4
    const k4 = deriveS4A(uid);
    if(!await authKeyA(pn, tg, 16, k4, uid)) throw new Error("Sector 4 认证失败");
    let tr4 = null; try{ tr4 = await readBlock(pn, tg, 19); }catch(e){}
    blocks[4] = [await readBlock(pn,tg,16), await readBlock(pn,tg,17), await readBlock(pn,tg,18),
                 makeTrailer(k4, S4B, tr4, [0x7F,0x07,0x88,0x69])];
    log("Sector 4 读取成功（含尾块）");

    // Sector 8/9（可选，手动密钥）
    const k8in = document.getElementById("k8").value.replace(/[^0-9a-fA-F]/g,"");
    const k9in = document.getElementById("k9").value.replace(/[^0-9a-fA-F]/g,"");
    let k8 = null, k9 = null;
    if(k8in.length === 12) k8 = fromHex(k8in);
    if(k9in.length === 12) k9 = fromHex(k9in);
    if(!k8 && k9) k8 = xor6(k9, T1);
    if(!k9 && k8) k9 = xor6(k8, T1);
    if(k8 && k9){
      try{
        if(!await authKeyA(pn, tg, 32, k8, uid)) throw new Error("S8 认证失败");
        let tr8 = null; try{ tr8 = await readBlock(pn, tg, 35); }catch(e){}
        blocks[8] = [await readBlock(pn,tg,32), await readBlock(pn,tg,33), await readBlock(pn,tg,34),
                     makeTrailer(k8, xor6(k8, T2), tr8, [0x78,0x77,0x88,0xBB])];
        if(!await authKeyA(pn, tg, 36, k9, uid)) throw new Error("S9 认证失败");
        let tr9 = null; try{ tr9 = await readBlock(pn, tg, 39); }catch(e){}
        blocks[9] = [await readBlock(pn,tg,36), await readBlock(pn,tg,37), await readBlock(pn,tg,38),
                     makeTrailer(k9, xor6(k9, T2), tr9, [0x78,0x77,0x88,0xBB])];
        log("Sector 8/9 读取成功（含尾块）");
      }catch(e){ log("Sector 8/9 读取失败: " + e.message); }
    }else{
      log("未提供 S8/S9 密钥，跳过水控1");
    }

    // 空闲扇区 5–7、10–15：尝试默认密钥 FF，读出默认尾块（与 PCR532 dump 一致）
    const kFF2 = [0xFF,0xFF,0xFF,0xFF,0xFF,0xFF];
    let freeOk = 0;
    for(const s of [5,6,7,10,11,12,13,14,15]){
      try{
        if(!await authKeyA(pn, tg, s*4, kFF2, uid)) continue;
        const arr = [];
        for(let b = 0; b < 3; b++) arr.push(await readBlock(pn, tg, s*4+b));
        let tr = null; try{ tr = await readBlock(pn, tg, s*4+3); }catch(e){}
        arr.push(makeTrailer(kFF2, kFF2, tr, [0xFF,0x07,0x80,0x69]));
        blocks[s] = arr;
        freeOk++;
      }catch(e){}
    }
    if(freeOk) log("空闲扇区读取完成（" + freeOk + " 个）");

    // 组装 dump（未读扇区为 0）
    const dump = new Uint8Array(1024);
    for(const [s, val] of Object.entries(blocks)){
      const arr = Array.isArray(val[0]) ? val : [val];
      arr.forEach((blk, idx)=> dump.set(blk, s*64 + idx*16));
    }
    const r = parseCard(Array.from(dump));
    render(document.getElementById("result"), r);
    lastReadDump = new Uint8Array(dump);
    if(typeof renderReaderHex === "function") renderReaderHex();
    document.getElementById("btnEditFromCard").disabled = false;
    log("完成（已保存到「编辑 dump」页可直接载入）");
  }catch(e){
    log("读取失败: " + e.message);
  }finally{
    busy = false; btn.disabled = false;
    document.getElementById("btnStop").disabled = true;
  }
});

