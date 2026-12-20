/* ================= 手机 NFC 读 / 写水控余额（真机 + 虚拟卡） =================
   读卡 → 在原生层重算校验与镜像块 → 同一次操作内写块 → 回读校验。
   原生调用：window.AndroidNfc.startWrite(specJson)；结果回调：window.onAndroidNfcWriteResult(json)
*/
(function () {
  const btnWrite = document.getElementById("btnNfcWrite");
  const btnPrefill = document.getElementById("btnNwPrefill");
  const msgEl = document.getElementById("nw_msg");
  const logEl = document.getElementById("nwLog");
  const curEl = document.getElementById("nw_cur");
  const modeSel = document.getElementById("nw_mode");
  const modeNote = document.getElementById("nw_modeNote");
  const vInfoEl = document.getElementById("nw_vcard_info");
  const fileEl = document.getElementById("nw_file");
  if (!btnWrite || !logEl) return;

  const bridge = (typeof window !== "undefined" && window.AndroidNfc) ? window.AndroidNfc : null;
  if (bridge) btnWrite.classList.remove("hidden");

  let waitTimer = null;
  let waiting = false;

  function mode() {
    try { return bridge ? String(bridge.mode()) : "none"; } catch (e) { return "none"; }
  }
  function isVirtual() { return mode() === "virtual"; }

  function msg(text, cls) {
    if (!msgEl) return;
    msgEl.textContent = text || "";
    msgEl.className = "msg" + (cls ? " " + cls : "");
  }

  function wl(text, cls) {
    const line = document.createElement("div");
    line.className = "wlog-line" + (cls ? " " + cls : "");
    const t = new Date().toLocaleTimeString();
    line.textContent = "[" + t + "] " + text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function val(id) {
    const el = document.getElementById(id);
    return el ? String(el.value).trim() : "";
  }
  function hexOnly(text) { return String(text || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase(); }
  function yuan(fen) {
    if (typeof fen !== "number" || fen < 0) return "—";
    return (fen / 100).toFixed(2) + " 元";
  }

  /** "" → null；非法 → throw；否则返回分（0..65535）。 */
  function fenOf(text) {
    if (!text) return null;
    const n = Number(text);
    if (isNaN(n)) throw new Error("金额不是数字：" + text);
    return Math.max(0, Math.min(65535, Math.round(n * 100)));
  }

  function currentDump() {
    try {
      if (typeof lastReadDump !== "undefined" && lastReadDump) return new Uint8Array(lastReadDump);
    } catch (e) {}
    return null;
  }

  function showCurrent() {
    if (!curEl) return;
    const d = currentDump();
    if (!d) {
      curEl.textContent = "当前余额：先点「读取」读一张卡（虚拟卡模式下点导出前需先读一次）";
      return;
    }
    let r = null;
    try { r = parseCard(Array.from(d)); } catch (e) { r = null; }
    if (!r) { curEl.textContent = "当前余额：上次读到的数据无法解析"; return; }
    const w1 = r.w1
      ? (r.w1.balance / 100).toFixed(2) + " 元" + (r.w1.ok ? "" : "（CRC 未通过）")
      : "未读到（需要 S8/S9 密钥）";
    const w2 = (r.w2.balance / 100).toFixed(2) + " 元" + (r.w2.ok ? "" : "（校验未通过）");
    curEl.textContent = "当前余额：水控1 " + w1 + " · 水控2 " + w2 + " · UID " + toHex(r.uid);
  }

  function prefill(force) {
    const d = currentDump();
    if (!d) { showCurrent(); return; }
    let r = null;
    try { r = parseCard(Array.from(d)); } catch (e) { r = null; }
    if (!r) { showCurrent(); return; }
    if (r.w1 && (force || val("nw_w1") === "")) {
      document.getElementById("nw_w1").value = (r.w1.balance / 100).toFixed(2);
    }
    if (force || val("nw_w2") === "") {
      document.getElementById("nw_w2").value = (r.w2.balance / 100).toFixed(2);
    }
    if (force) {
      document.getElementById("nw_b4").value = String(r.w2.b4);
      document.getElementById("nw_b10").value = (r.w2.b10 & 0xFF).toString(16).toUpperCase().padStart(2, "0");
    }
    showCurrent();
  }

  function loadVirtualIntoViewer() {
    if (!bridge || !isVirtual()) return;
    try {
      const hex = bridge.getDumpHex();
      if (!hex || hex.length !== 2048) return;
      const bytes = new Uint8Array(fromHex(hex));
      lastReadDump = bytes;
      render(document.getElementById("result"), parseCard(Array.from(bytes)));
      if (typeof renderReaderHex === "function") renderReaderHex();
      const b = document.getElementById("btnEditFromCard");
      if (b) b.disabled = false;
    } catch (e) {}
  }

  function refreshVCard() {
    if (vInfoEl) {
      if (!isVirtual()) {
        vInfoEl.textContent = "虚拟卡：当前为手机 NFC 模式（切到「虚拟卡」可离线验证同一套读写逻辑）";
      } else {
        try {
          const inf = JSON.parse(bridge.virtualInfo());
          vInfoEl.textContent = "虚拟卡 UID " + inf.uid
            + " · 水控1 " + yuan(inf.w1) + " · 水控2 " + yuan(inf.w2)
            + ((inf.w1Valid && inf.w2Valid) ? "" : "（有校验异常）");
        } catch (e) {
          vInfoEl.textContent = "虚拟卡：读取概况失败";
        }
      }
    }
    if (!isVirtual()) return;
    try {
      const kk = JSON.parse(bridge.virtualKeys());
      const k8el = document.getElementById("k8");
      const k9el = document.getElementById("k9");
      if (k8el && !hexOnly(k8el.value) && kk.k8) k8el.value = kk.k8;
      if (k9el && !hexOnly(k9el.value) && kk.k9) k9el.value = kk.k9;
    } catch (e) {}
  }

  function refreshMode() {
    const m = mode();
    if (modeNote) {
      let reason = "";
      try { reason = bridge && bridge.modeReason ? String(bridge.modeReason()) : ""; } catch (e) {}
      modeNote.textContent = (m === "nfc" ? "▣ 手机 NFC · " : m === "virtual" ? "▣ 虚拟卡 · " : "▣ 未连接 · ") + reason;
      modeNote.className = "msg" + (m === "virtual" ? " note-virtual" : "");
    }
    loadVirtualIntoViewer();
    refreshVCard();
    prefill(false);
  }

  if (modeSel) {
    modeSel.addEventListener("change", function () {
      if (!bridge) { msg("当前不是安卓 App 环境", "err"); return; }
      try { bridge.setMode(modeSel.value); } catch (e) {}
      wl("卡片来源切换为：" + modeSel.value);
      refreshMode();
    });
  }

  if (btnPrefill) btnPrefill.addEventListener("click", function () { prefill(true); });

  function clearWaitTimer() {
    if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
  }

  btnWrite.addEventListener("click", function () {
    if (!bridge) { msg("当前不是安卓 App 环境", "err"); return; }
    let available = false;
    try { available = !!bridge.isAvailable(); } catch (e) { available = false; }
    if (!available) { msg("NFC 不可用且虚拟卡不可用", "err"); return; }
    if (waiting) { msg("上一次操作还没结束，请稍等或取消", "warn"); return; }

    let w1 = null, w2 = null;
    try {
      w1 = fenOf(val("nw_w1"));
      w2 = fenOf(val("nw_w2"));
    } catch (e) {
      msg(e.message, "err");
      return;
    }
    if (w1 === null && w2 === null) { msg("请至少填写水控1或水控2的目标余额（留空 = 不改）", "err"); return; }
    if (w1 === 0) wl("提示 · 水控1 余额写 0 会让水机报 Er-0b（金额为0）", "warn");
    if (w1 !== null && w1 > 1500) wl("提示 · 水控1 目标超过 15.00 元，水机物理识别上限为 15.00（可能报 Er-22）", "warn");

    const spec = {
      k8: hexOnly(val("k8")),
      k9: hexOnly(val("k9")),
      dryRun: document.getElementById("nw_dry").checked,
      verify: document.getElementById("nw_verify").checked,
      rawNfcA: document.getElementById("nw_raw").checked
    };
    if (w1 !== null) spec.w1Fen = w1;
    if (w2 !== null) spec.w2Fen = w2;

    const d = currentDump();
    if (d) {
      spec.expectedUid = Array.from(d.slice(0, 4))
        .map(function (b) { return (b & 0xFF).toString(16).toUpperCase().padStart(2, "0"); }).join("");
    }

    const b4txt = val("nw_b4");
    if (b4txt) {
      const b4 = parseInt(b4txt, 10);
      if (isNaN(b4) || b4 < 0 || b4 > 255) { msg("交易次数 b4 应为 0~255 的十进制整数", "err"); return; }
      spec.b4 = b4;
    }
    const b10txt = val("nw_b10");
    if (b10txt) {
      const b10 = parseInt(hexOnly(b10txt), 16);
      if (isNaN(b10) || b10 < 0 || b10 > 255) { msg("计数 b10 应为 00~FF 的十六进制", "err"); return; }
      spec.b10 = b10;
    }

    if (w1 !== null && !spec.k9 && !spec.k8) { msg("要写水控1 需在「水控1 密钥」里填 S8 或 S9 的 KeyA", "err"); return; }

    const virtual = isVirtual();
    btnWrite.disabled = true;
    waiting = true;
    msg(virtual ? "正在写入虚拟卡…" : "请贴卡（卡若已在感应区，请先拿开 3 秒再贴一次）");
    wl((spec.dryRun ? "试运行" : "写入") + "（" + (virtual ? "虚拟卡" : "手机 NFC") + "）："
       + (w1 !== null ? "水控1→" + yuan(w1) + " " : "")
       + (w2 !== null ? "水控2→" + yuan(w2) : ""));

    try {
      bridge.startWrite(JSON.stringify(spec));
    } catch (e) {
      waiting = false;
      btnWrite.disabled = false;
      msg("调用失败：" + e.message, "err");
      return;
    }

    clearWaitTimer();
    waitTimer = setTimeout(function () {
      if (!waiting) return;
      waiting = false;
      btnWrite.disabled = false;
      msg(virtual
        ? "虚拟卡写入无响应（请查看日志）"
        : "没等到贴卡事件：把卡拿开 3 秒，再点一次按钮，然后立刻把卡贴上去", "warn");
      wl(virtual ? "超时 · 未收到结果" : "超时 · 这期间没有收到「贴卡」事件（卡一直贴着时系统不会重复上报）", "warn");
      try { if (bridge.cancelPending) bridge.cancelPending(); } catch (e) {}
    }, virtual ? 20000 : 45000);
  });

  window.onAndroidNfcWriteResult = function (jsonStr) {
    waiting = false;
    clearWaitTimer();
    btnWrite.disabled = false;

    let res = null;
    try { res = JSON.parse(jsonStr); } catch (e) { msg("写入结果解析失败", "err"); return; }

    if (res.error && !res.targets) {
      msg("写卡失败：" + res.error, "err");
      wl("失败 · " + res.error, "err");
      return;
    }

    const ok = !!res.ok;
    const srcTxt = res.source === "virtual" ? "虚拟卡" : "手机 NFC";
    if (res.dryRun) msg("试运行完成（未写入任何数据）", ok ? "ok" : "err");
    else msg((ok ? "写入完成" : "写入未全部成功") + " · " + srcTxt, ok ? "ok" : "err");
    wl("UID " + (res.uid || "?") + " · " + srcTxt + " · 耗时 " + (res.elapsedMs || 0) + " ms · " + (ok ? "全部成功" : "存在失败项"), ok ? "ok" : "err");

    const t = res.targets || {};
    if (t.w2) {
      const a = t.w2;
      wl("水控2：" + yuan(a.before) + " → " + yuan(a.after)
         + (a.beforeValid === false ? "（原块校验未通过）" : "")
         + " · " + (a.ok ? "成功" : "失败") + (a.note ? "（" + a.note + "）" : ""));
      if (a.warn) wl("  " + a.warn, "warn");
    }
    if (t.w1) {
      const a = t.w1;
      wl("水控1：" + (a.skipped ? "跳过（" + a.skipped + "）" : yuan(a.before) + " → " + yuan(a.after))
         + (a.skipped ? "" : " · " + (a.ok ? "成功" : "失败") + (a.note ? "（" + a.note + "）" : "")));
      if (a.warn) wl("  " + a.warn, "warn");
    }

    (res.writes || []).forEach(function (w) {
      wl("B" + w.block + " · " + (w.ok ? "OK" : "失败") + " · " + (w.mode ? w.mode + " " : "")
         + (w.verified === false ? "回读不一致 " : "") + (w.error ? w.error : ""), w.ok ? "ok" : "err");
    });
    (res.errors || []).forEach(function (x) { wl("  " + x, "err"); });

    if (res.blocks && Object.keys(res.blocks).length) {
      let dump = currentDump() || new Uint8Array(1024);
      let merged = 0;
      Object.keys(res.blocks).forEach(function (k) {
        const bi = Number(k);
        const fb = fromHex(res.blocks[k]);
        if (bi >= 0 && bi < 64 && fb.length === 16) { dump.set(fb, bi * 16); merged++; }
      });
      lastReadDump = dump;
      try {
        render(document.getElementById("result"), parseCard(Array.from(dump)));
        if (typeof renderReaderHex === "function") renderReaderHex();
        const ed = document.getElementById("btnEditFromCard");
        if (ed) ed.disabled = false;
      } catch (e) {}
      if (merged) wl("页面数据已按写入结果刷新（" + merged + " 个块）");
    }

    if (res.source === "virtual" && ok && !res.dryRun) {
      wl("已写入虚拟卡：可点「导出 dump」保存，再用 PN532 烧回实体卡", "ok");
    }
    refreshVCard();
    prefill(false);
  };

  /* ---------- 虚拟卡：导出 / 导入 / 重置 / 自检 ---------- */
  const btnExport = document.getElementById("btnNwExport");
  if (btnExport) {
    btnExport.addEventListener("click", function () {
      if (!bridge) { msg("当前不是安卓 App 环境", "err"); return; }
      try {
        const hex = bridge.getDumpHex();
        if (!hex || hex.length !== 2048) { msg("虚拟卡数据异常", "err"); return; }
        const bytes = new Uint8Array(fromHex(hex));
        const uid = Array.from(bytes.slice(0, 4)).map(function (b) {
          return (b & 0xFF).toString(16).toUpperCase().padStart(2, "0"); }).join("");
        const name = "virtual-card-" + (uid || "0000") + ".dump";
        const blob = new Blob([bytes], { type: "application/octet-stream" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        msg("已导出 " + name, "ok");
        wl("导出虚拟卡 " + name + "（1024 字节）");
      } catch (e) {
        msg("导出失败：" + e.message, "err");
      }
    });
  }

  if (fileEl) {
    fileEl.addEventListener("change", function (ev) {
      const f = ev.target.files[0];
      ev.target.value = "";
      if (!f) return;
      const reader = new FileReader();
      reader.onload = function () {
        try {
          const bytes = new Uint8Array(reader.result);
          if (bytes.length !== 1024) { msg("dump 需要 1024 字节，当前 " + bytes.length, "err"); return; }
          const hex = Array.from(bytes).map(function (b) {
            return (b & 0xFF).toString(16).toUpperCase().padStart(2, "0"); }).join("");
          if (!bridge || !bridge.setDumpHex(hex)) { msg("导入失败（原生接口不可用）", "err"); return; }
          if (typeof edLoad === "function") { try { edLoad(bytes, f.name); } catch (e) {} }
          lastReadDump = bytes;
          render(document.getElementById("result"), parseCard(Array.from(bytes)));
          if (typeof renderReaderHex === "function") renderReaderHex();
          refreshVCard();
          prefill(false);
          wl("已导入虚拟卡：" + f.name);
          msg("已导入 " + f.name, "ok");
        } catch (e) {
          msg("导入失败：" + e.message, "err");
        }
      };
      reader.readAsArrayBuffer(f);
    });
  }

  const btnReset = document.getElementById("btnNwReset");
  if (btnReset) {
    btnReset.addEventListener("click", function () {
      if (!bridge) { msg("当前不是安卓 App 环境", "err"); return; }
      try {
        bridge.resetVirtualCard();
        refreshVCard();
        loadVirtualIntoViewer();
        prefill(false);
        wl("虚拟卡已重置为演示卡（assets/demo.dump）");
        msg("已重置为演示卡", "ok");
      } catch (e) {
        msg("重置失败：" + e.message, "err");
      }
    });
  }

  const btnSelf = document.getElementById("btnNwSelfTest");
  if (btnSelf) {
    btnSelf.addEventListener("click", function () {
      if (!bridge || !bridge.selfTest) { msg("当前不是安卓 App 环境", "err"); return; }
      try {
        const r = bridge.selfTest();
        wl("设备内自检：" + r, /PASS/.test(r) ? "ok" : "err");
        msg(r, /PASS/.test(r) ? "ok" : "err");
      } catch (e) {
        msg("自检失败：" + e.message, "err");
      }
    });
  }

  /* 读卡完成后刷新（android-nfc.js 调用） */
  window.nfcAfterRead = function () {
    refreshVCard();
    prefill(false);
  };

  refreshMode();
  if (bridge) {
    try { modeSel.value = "auto"; } catch (e) {}
  }
})();
