/* ================= 写入卡片 =================
   把已保存的 dump 写回卡片，并输出逐扇区、逐块的详细日志。
*/
(function(){
  const btn = document.getElementById("btnWriteCard");
  const msgEl = document.getElementById("writeMsg");
  const logEl = document.getElementById("writeLog");
  if(!btn || !msgEl) return;

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function fixWalletCheck(d, sector){
    const o = sector * 64;
    const b0 = d.subarray(o, o + 16);
    const b1 = d.subarray(o + 16, o + 32);
    const b2 = d.subarray(o + 32, o + 48);
    let x = 0;
    for(const b of b0) x ^= b;
    for(const b of b1) x ^= b;
    for(let i = 0; i < 9; i++) x ^= b2[i];
    d[o + 32 + 9] = x & 0xFF;
  }

  function wmsg(text, cls){
    msgEl.textContent = text || "";
    msgEl.className = "msg" + (cls ? " " + cls : "");
  }

  function wlog(text, cls){
    if(!logEl) return;
    const line = document.createElement("div");
    line.className = "wlog-line" + (cls ? " " + cls : "");
    const t = new Date().toLocaleTimeString();
    line.textContent = "[" + t + "] " + text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function parseSectorList(text){
    const set = new Set();
    const parts = String(text).split(/[,，\s]+/).filter(Boolean);
    if(!parts.length) throw new Error("请填写要写入的扇区");
    for(const part of parts){
      const m = part.match(/^(\d+)(?:-(\d+))?$/);
      if(!m) throw new Error("扇区格式应为 1,2,3 或 1-4");
      let a = parseInt(m[1],10), b = m[2] ? parseInt(m[2],10) : a;
      if(a > b){ const t = a; a = b; b = t; }
      for(let s = a; s <= b; s++){
        if(s < 0 || s > 15) throw new Error("扇区号必须在 0-15");
        set.add(s);
      }
    }
    return Array.from(set).sort((x,y)=>x-y);
  }

  async function ensureCard(){
    for(let i = 0; i < 10; i++){
      try{
        const card = await listPassive(pn);
        if(card) return card;
      }catch(e){}
      await sleep(200);
    }
    throw new Error("未找到卡片");
  }

  async function authAny(tg, block, keyA, keyB, uid){
    try{ if(await authKeyA(pn, tg, block, keyA, uid)) return "KeyA"; }catch(e){}
    try{ if(keyB && await authKeyB(pn, tg, block, keyB, uid)) return "KeyB"; }catch(e){}
    return null;
  }

  function dumpHasWater1(dump){
    return dump[9*64+16] === 0x10 && dump[9*64+17] === 0xAC &&
           dump[9*64+18] === 0x0C && dump[9*64+19] === 0xAF;
  }

  /* 从 dump 的尾块里取 KeyA（PCR532 导出的 dump 会带密钥；读卡生成的 dump 尾块为 0） */
  function keyFromTrailer(sector, dump){
    const off = sector*64 + 3*16;
    const k = Array.from(dump.slice(off, off + 6));
    if(k.every(x => x === 0x00) || k.every(x => x === 0xFF)) return null;
    return k;
  }

  async function writeCard(){
    if(!editBytes) return wmsg("请先载入 dump", "err");
    if(!pn) return wmsg("请先连接读卡器", "err");
    if(BUSY) return wmsg("有操作正在进行", "err");
    if(document.getElementById("btnEditDownload").disabled)
      return wmsg("请先点「保存修改」", "err");

    BUSY = true;
    btn.disabled = true;
    if(logEl) logEl.innerHTML = "";
    wmsg("写入中…");

    try{
      const dump = new Uint8Array(editBytes);
      fixWalletCheck(dump, 2);
      fixWalletCheck(dump, 3);
      const uid = Array.from(dump.slice(0,4));
      const uidTxt = uid.map(b => b.toString(16).toUpperCase().padStart(2,"0")).join(" ");
      wlog("写入开始 · dump UID " + uidTxt);
      // 提前读一次卡，检查卡 UID 是否与 dump 一致
      try{
        const probe = await ensureCard();
        const cardUidTxt = Array.from(probe.uid || []).map(b => b.toString(16).toUpperCase().padStart(2,"0")).join(" ");
        if(cardUidTxt && cardUidTxt !== uidTxt){
          wlog("提示 · 卡 UID " + cardUidTxt + " 与 dump 不一致，S1–4 密钥按 dump UID 推导，可能认证失败", "warn");
        }
      }catch(e){ wlog("提示 · 未读到卡片，请把卡放到读卡器上", "warn"); }
      const hasW1 = dumpHasWater1(dump);

      const k8in = document.getElementById("k8").value.replace(/[^0-9a-fA-F]/g, "");
      const k9in = document.getElementById("k9").value.replace(/[^0-9a-fA-F]/g, "");
      let k8 = k8in.length === 12 ? fromHex(k8in) : null;
      let k9 = k9in.length === 12 ? fromHex(k9in) : null;
      let k8src = k8 ? "读卡页" : "";
      let k9src = k9 ? "读卡页" : "";

      if(!k8){
        const t = keyFromTrailer(8, dump);
        if(t){ k8 = t; k8src = "dump 尾块"; }
      }
      if(!k9){
        const t = keyFromTrailer(9, dump);
        if(t){ k9 = t; k9src = "dump 尾块"; }
      }
      if(!k8 && k9){ k8 = xor6(k9, T1); k8src = "由 S9 推导"; }
      if(!k9 && k8){ k9 = xor6(k8, T1); k9src = "由 S8 推导"; }

      const hex6 = k => k ? k.map(b => b.toString(16).toUpperCase().padStart(2,"0")).join(" ") : "—";
      if(k8) wlog("密钥 · S8 " + hex6(k8) + "（来源 " + k8src + "）");
      if(k9) wlog("密钥 · S9 " + hex6(k9) + "（来源 " + k9src + "）");
      if(!k8 && !k9 && hasW1) wlog("提示 · dump 有水控1数据但缺少 S8/S9 密钥（可在读卡页填入 KeyA）", "warn");

      const selected = parseSectorList(document.getElementById("wrSectors").value);
      const wanted = selected.filter(s => s !== 0);
      if(selected.includes(0)) wlog("提示 · Sector 0 由复选框控制，列表中的 0 已忽略", "warn");
      if(!wanted.length) throw new Error("没有可写入的扇区（0 扇区请用复选框）");

      const kFF3 = [0xFF,0xFF,0xFF,0xFF,0xFF,0xFF];
      const jobs = [];
      const missingKeys = [];
      for(const s of wanted){
        if(s >= 1 && s <= 3){
          const k = deriveS123(uid);
          jobs.push({ s, keyA: k, keyB: k, from: "UID 推导" });          // S1–3: KeyA = KeyB
        }else if(s === 4){
          jobs.push({ s, keyA: deriveS4A(uid), keyB: S4B, from: "UID 推导" }); // S4: KeyB 常量
        }else if(s === 8){
          if(!k8) missingKeys.push("S8");
          else jobs.push({ s, keyA: k8, keyB: xor6(k8, T2), from: k8src || "S8 密钥" });
        }else if(s === 9){
          if(!k9) missingKeys.push("S9");
          else jobs.push({ s, keyA: k9, keyB: xor6(k9, T2), from: k9src || "S9 密钥" });
        }else{
          jobs.push({ s, keyA: kFF3, keyB: kFF3, from: "KeyA=FF" });      // 空闲扇区: KeyA=KeyB=FF
        }
      }

      if(missingKeys.length){
        throw new Error("要写 " + missingKeys.join("/") + "，但没有密钥（读卡页填写，或使用带尾块密钥的 dump）");
      }

      // 没有尾块数据就拒绝写入
      const noTrailer = jobs.filter(j => {
        const off = j.s*64 + 48;
        return Array.from(dump.slice(off, off + 16)).every(b => b === 0);
      });
      if(noTrailer.length){
        const list = noTrailer.map(j => "S" + j.s).join("、");
        wlog("拒绝 · 缺少尾块数据：" + list, "err");
        wlog("提示 · 请重新读卡补全尾块，或使用带尾块密钥的 dump", "warn");
        wmsg("拒绝 · 缺少尾块数据（" + list + "）", "err");
        return;
      }

      wlog("计划 · 扇区 " + jobs.map(j => "S" + j.s).join("、"));
      if(!document.getElementById("wrTrailer").checked) wlog("选项 · 尾块 不写（只写数据块）", "warn");

      const writeTrailer = document.getElementById("wrTrailer").checked;
      let ok = 0, fail = 0;

      for(const job of jobs){
        const keyB = job.keyB;
        const base = job.s * 4;

        async function tryDataWith(key, modeLabel){
          const card = await ensureCard();
          const tg = card.tg;
          const authUid = Array.from(card.uid || uid);
          const okAuth = modeLabel === "KeyA"
            ? await authKeyA(pn, tg, base, key, authUid)
            : await authKeyB(pn, tg, base, key, authUid);
          if(!okAuth) return { auth: false, results: [] };
          const results = [];
          for(let b = 0; b < 3; b++){
            const data = Array.from(dump.slice((base+b)*16, (base+b)*16+16));
            let r = null;
            try{ r = await writeBlockEx(pn, tg, base+b, data); }catch(e){ r = { ok:false, status:-1 }; }
            results.push({ b, ok: r.ok, status: r.status });
          }
          return { auth: true, results };
        }

        wlog("S" + job.s + " · 寻卡成功，认证中（" + job.from + "）");

        // 数据块默认用 KeyB（S1–3 KeyB=KeyA、S4 KeyB 常量、S8/S9 KeyB=KeyA^T2）
        let attempt = await tryDataWith(keyB, "KeyB");
        let modeTxt = "KeyB";
        if(!attempt.auth){
          attempt = await tryDataWith(job.keyA, "KeyA");
          modeTxt = "KeyA";
        }
        if(!attempt.auth){
          wlog("S" + job.s + " · 跳过：KeyB / KeyA 认证失败", "err");
          fail++;
          continue;
        }
        wlog("S" + job.s + " · 认证 " + modeTxt + " 通过", "ok");

        let results = attempt.results;
        let bad = results.filter(r => !r.ok);

        // KeyB 认证成功但写不进去：个别访问位只允许 KeyA 写，回退重试
        if(bad.length && modeTxt === "KeyB"){
          wlog("S" + job.s + " · 提示：KeyB 写入被拒，改用 KeyA 重试", "warn");
          const second = await tryDataWith(job.keyA, "KeyA");
          if(second.auth){
            results = second.results;
            bad = results.filter(r => !r.ok);
            modeTxt = "KeyA";
            wlog("S" + job.s + " · 认证 KeyA 通过", "ok");
          }
        }

        let sectorOk = true;
        for(const r of results){
          if(r.ok) wlog("S" + job.s + " · B" + (base + r.b) + " 写入成功", "ok");
          else{
            wlog("S" + job.s + " · B" + (base + r.b) + " 写入失败 status=" + (r.status >= 0 ? "0x" + r.status.toString(16).toUpperCase() : "异常"), "err");
            sectorOk = false;
          }
        }

        if(writeTrailer){
          const card = await ensureCard();
          const tg = card.tg;
          const authUid = Array.from(card.uid || uid);
          let authMode = await authKeyA(pn, tg, base+3, job.keyA, authUid) ? "KeyA" : null;
          if(!authMode && await authKeyB(pn, tg, base+3, keyB, authUid)) authMode = "KeyB";
          if(!authMode){
            wlog("S" + job.s + " · 尾块 B" + (base+3) + " 认证失败，跳过", "warn");
          }else{
            const data = Array.from(dump.slice((base+3)*16, (base+3)*16+16));
            let r = null;
            try{ r = await writeBlockEx(pn, tg, base+3, data); }catch(e){ r = { ok:false, status:-1 }; }
            if(r.ok) wlog("S" + job.s + " · 尾块 B" + (base+3) + " 写入成功", "ok");
            else wlog("S" + job.s + " · 尾块 B" + (base+3) + " 写入失败 status=" + (r.status >= 0 ? "0x" + r.status.toString(16).toUpperCase() : "异常") + "（可能被访问位锁定）", "warn");
          }
        }

        if(sectorOk) ok++;
        else fail++;
      }

      if(document.getElementById("wrS0").checked){
        const card = await ensureCard();
        const tg = card.tg;
        const ff = [0xFF,0xFF,0xFF,0xFF,0xFF,0xFF];
        wlog("Sector 0 · 认证中（KeyA=FF）");
        const authMode = await authAny(tg, 0, ff, ff, card.uid);
        if(!authMode){
          wlog("Sector 0 · 跳过：认证失败（非 CUID 卡？）", "err");
        }else{
          let r = null;
          try{ r = await writeBlockEx(pn, tg, 0, Array.from(dump.slice(0,16))); }catch(e){ r = { ok:false, status:-1 }; }
          if(r.ok) wlog("Sector 0 · B0（UID）写入成功", "ok");
          else wlog("Sector 0 · B0 写入失败 status=" + (r.status >= 0 ? "0x" + r.status.toString(16).toUpperCase() : "异常"), "err");
        }
      }

      wmsg("结果 · 成功 " + ok + " 个扇区，失败 " + fail, fail ? "warn" : "ok");
      wlog("结果 · 成功 " + ok + " 个扇区，失败 " + fail, fail ? "warn" : "ok");
    }catch(e){
      wmsg("异常 · " + e.message, "err");
      wlog("异常 · " + e.message, "err");
    }finally{
      BUSY = false;
      btn.disabled = false;
    }
  }

  btn.addEventListener("click", writeCard);
})();
