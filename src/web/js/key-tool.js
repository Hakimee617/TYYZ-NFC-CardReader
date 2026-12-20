/* ================= S8 / S9 密钥互转 =================
   关系（卡内固定调度）：
     S9 KeyA = S8 KeyA ^ T1        T1 = 00 01 20 00 00 04
     S8 KeyB = S8 KeyA ^ T2        T2 = 60 84 2D 00 00 0C
     S9 KeyB = S9 KeyA ^ T2
   输入任意一把，算出四把；可一键填入上方读卡密钥框。
*/
(function(){
  const typeEl  = document.getElementById("keyType");
  const inputEl = document.getElementById("keyInput");
  const msgEl   = document.getElementById("keyToolMsg");
  const resEl   = document.getElementById("keyToolResult");
  const btnConvert = document.getElementById("btnKeyConvert");
  const btnFill    = document.getElementById("btnKeyFill");
  let last = null;

  function msg(t, cls){
    msgEl.textContent = t || "";
    msgEl.className = "msg" + (cls ? " " + cls : "");
  }

  inputEl.addEventListener("input", () => {
    inputEl.value = inputEl.value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  });

  function compute(){
    const hex = inputEl.value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    inputEl.value = hex;
    if(hex.length !== 12){
      last = null;
      resEl.innerHTML = "";
      msg("请输入 12 位十六进制（6 字节）", "err");
      return;
    }
    const k = fromHex(hex);
    const t = typeEl.value;
    let s8a;
    if(t === "s8a")      s8a = k;
    else if(t === "s8b") s8a = xor6(k, T2);
    else if(t === "s9a") s8a = xor6(k, T1);
    else                 s8a = xor6(xor6(k, T2), T1);   // s9b

    const s8b = xor6(s8a, T2);
    const s9a = xor6(s8a, T1);
    const s9b = xor6(s9a, T2);
    last = { s8a, s8b, s9a, s9b };

    const row = (name, arr) => {
      const hex = toHexStr(arr);
      return `<div class="key-row"><span class="key-name">${name}</span><code class="key-val">${hex}</code><button class="copy-btn" data-copy="${hex}">复制</button></div>`;
    };
    const srcLabel = typeEl.options[typeEl.selectedIndex].text;
    const items = [["S8 KeyA", s8a], ["S8 KeyB", s8b], ["S9 KeyA", s9a], ["S9 KeyB", s9b]]
      .filter(it => it[0] !== srcLabel);
    resEl.innerHTML = '<div class="key-list">' + items.map(it => row(it[0], it[1])).join("") + '</div>';
    msg("已由 " + srcLabel + " 推导出 3 把密钥", "ok");
  }

  btnConvert.addEventListener("click", compute);
  inputEl.addEventListener("keydown", e => { if(e.key === "Enter") compute(); });
  typeEl.addEventListener("change", () => { if(last || inputEl.value) compute(); });

  btnFill.addEventListener("click", () => {
    if(!last){ msg("请先转换出一组密钥", "err"); return; }
    document.getElementById("k8").value = toHexStr(last.s8a);
    document.getElementById("k9").value = toHexStr(last.s9a);
    msg("已填入上方读卡密钥框（S8/S9 KeyA）", "ok");
    if(typeof log === "function") log("已将 S8/S9 KeyA 填入读卡密钥框");
  });
})();
