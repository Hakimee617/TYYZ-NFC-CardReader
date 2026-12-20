/* ================= 手机 NFC 写入编辑区的改动（扇区 1–4，免密钥） =================
   消费钱包（S2/S3）的 KeyA 由 UID 推导，水控2（S4）KeyA 同样是 UID 派生，
   所以这些扇区不需要 S8/S9 的密钥就能在手机上写。
*/
(function () {
  const btn = document.getElementById("btnPhoneWrite");
  if (!btn) return;
  const bridge = (typeof window !== "undefined" && window.AndroidNfc) ? window.AndroidNfc : null;
  if (bridge) btn.classList.remove("hidden");

  const logEl = document.getElementById("writeLog");
  const msgEl = document.getElementById("writeMsg");

  function plog(text, cls) {
    if (!logEl) return;
    const line = document.createElement("div");
    line.className = "wlog-line" + (cls ? " " + cls : "");
    line.textContent = "[" + new Date().toLocaleTimeString() + "] " + text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function pmsg(text, cls) {
    if (!msgEl) return;
    msgEl.textContent = text || "";
    msgEl.className = "msg" + (cls ? " " + cls : "");
  }
  function hexOnly(t) { return String(t || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase(); }
  function hex16(buf, off) {
    return Array.from(buf.slice(off, off + 16))
      .map(function (b) { return (b & 0xFF).toString(16).toUpperCase().padStart(2, "0"); }).join("");
  }
  function mode() { try { return bridge ? String(bridge.mode()) : "none"; } catch (e) { return "none"; } }

  let pending = false;

  btn.addEventListener("click", function () {
    if (!bridge) { pmsg("当前不是安卓 App 环境", "err"); return; }
    let eb = null, eo = null;
    try { eb = editBytes; eo = editOriginal; } catch (e) {}
    if (!eb || !eo) { pmsg("请先在编辑页载入 dump 或从卡载入", "err"); return; }
    if (pending) { pmsg("上一次写入还没结束", "warn"); return; }

    const patch = {};
    let changed = 0;
    for (let s = 1; s <= 4; s++) {
      for (let b = 0; b < 3; b++) {
        const blk = s * 4 + b, off = blk * 16;
        let diff = false;
        for (let i = 0; i < 16; i++) { if (eb[off + i] !== eo[off + i]) { diff = true; break; } }
        if (diff) { patch[blk] = hex16(eb, off); changed++; }
      }
    }
    if (changed === 0) { pmsg("扇区 1–4 没有改动，无需写入", "warn"); return; }

    const spec = {
      k8: hexOnly(document.getElementById("k8").value),
      k9: hexOnly(document.getElementById("k9").value),
      verify: true,
      patch: patch
    };
    const d = (typeof lastReadDump !== "undefined" && lastReadDump) ? lastReadDump : eb;
    spec.expectedUid = Array.from(d.slice(0, 4))
      .map(function (b) { return (b & 0xFF).toString(16).toUpperCase().padStart(2, "0"); }).join("");

    pending = true;
    btn.disabled = true;
    const virtual = mode() === "virtual";
    pmsg(virtual ? "正在写入虚拟卡…" : "请把卡片贴到手机 NFC 感应区…");
    plog("手机写入改动：" + Object.keys(patch).map(function (k) { return "B" + k; }).join("、")
         + "（" + (virtual ? "虚拟卡" : "手机 NFC") + "，免密钥扇区）");

    try {
      bridge.startWrite(JSON.stringify(spec));
    } catch (e) {
      pending = false; btn.disabled = false;
      pmsg("调用失败：" + e.message, "err");
      return;
    }
    setTimeout(function () {
      if (!pending) return;
      pending = false; btn.disabled = false;
      pmsg("等待结果超时", "warn");
      plog("超时 · 未收到写入结果", "warn");
    }, virtual ? 20000 : 45000);
  });

  /* 结果回调：nfc-write.js 已定义 onAndroidNfcWriteResult，这里包一层只处理 patch 场景 */
  const prev = window.onAndroidNfcWriteResult;
  window.onAndroidNfcWriteResult = function (jsonStr) {
    let res = null;
    try { res = JSON.parse(jsonStr); } catch (e) { res = null; }
    if (res && res.patch) {
      pending = false;
      btn.disabled = false;
      const ok = !!res.ok;
      pmsg(ok ? "改动已写入卡片" : "部分块写入失败", ok ? "ok" : "err");
      res.patch.forEach(function (row) {
        plog("B" + row.block + " · " + (row.ok ? "OK" : "失败") + (row.error ? " · " + row.error : ""),
             row.ok ? "ok" : "err");
      });
      (res.errors || []).forEach(function (x) { plog("  " + x, "err"); });
      try {
        if (res.blocks) {
          Object.keys(res.blocks).forEach(function (k) {
            const bi = Number(k), hx = res.blocks[k];
            if (bi > 0 && bi < 64 && hx && hx.length === 32) {
              const arr = fromHex(hx);
              if (arr.length === 16) {
                editBase = editBase || new Uint8Array(1024);
                editBase.set(arr, bi * 16);
              }
            }
          });
          if (typeof renderHexView === "function") renderHexView();
        }
      } catch (e) {}
    }
    if (typeof prev === "function") {
      try { prev(jsonStr); } catch (e) {}
    }
  };
})();
