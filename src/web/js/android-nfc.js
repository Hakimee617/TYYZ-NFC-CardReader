/* 安卓 NFC 桥：真机 NFC 读卡 + 虚拟卡（无 NFC 环境）共用同一套回调 */
/* ================= 安卓 NFC（真机 / 虚拟卡） ================= */
const AndroidNfc = (typeof window !== "undefined" && window.AndroidNfc) ? window.AndroidNfc : null;
const btnNfcRead = document.getElementById("btnNfcRead");

function nfcBridgeMode(){
  try{ return AndroidNfc ? String(AndroidNfc.mode()) : "none"; }catch(e){ return "none"; }
}
function nfcIsVirtual(){ return nfcBridgeMode() === "virtual"; }

if(AndroidNfc){
  btnNfcRead.classList.remove("hidden");
  try{ btnNfcRead.textContent = nfcIsVirtual() ? "读取虚拟卡" : "手机 NFC 读卡"; }catch(e){}
}

window.onAndroidNfcResult = function(jsonStr){
  let res;
  try{ res = JSON.parse(jsonStr); }
  catch(e){ log("读卡返回数据解析失败"); btnNfcRead.disabled = false; return; }
  if(res.error){
    log("读卡失败：" + res.error);
    btnNfcRead.disabled = false;
    return;
  }
  const bytes = new Uint8Array(1024);
  const blocks = res.blocks || {};
  for(const key of Object.keys(blocks)){
    const bi = parseInt(key, 10);
    const data = fromHex(blocks[key]);
    if(bi >= 0 && bi < 64 && data.length === 16) bytes.set(data, bi * 16);
  }
  const r = parseCard(Array.from(bytes));
  render(document.getElementById("result"), r);
  lastReadDump = new Uint8Array(bytes);
  if(typeof renderReaderHex === "function") renderReaderHex();
  document.getElementById("btnEditFromCard").disabled = false;
  const src = res.source === "virtual" ? "虚拟卡" : "手机 NFC";
  log(src + " 读取完成：UID=" + toHex(Array.from(bytes.slice(0,4))) + "，读到 " + (res.readCount || 0) + " 块");
  (res.errors || []).forEach(x => log("  " + x));
  if(typeof nfcAfterRead === "function"){ try{ nfcAfterRead(res); }catch(e){} }
  btnNfcRead.disabled = false;
};

btnNfcRead.addEventListener("click", () => {
  if(!AndroidNfc){ log("当前不是安卓 App 环境"); return; }
  let available = false;
  try{ available = !!AndroidNfc.isAvailable(); }catch(e){}
  if(!available){ log("手机 NFC 不可用或未开启"); return; }
  const k8 = document.getElementById("k8").value.replace(/[^0-9a-fA-F]/g,"");
  const k9 = document.getElementById("k9").value.replace(/[^0-9a-fA-F]/g,"");
  const virtual = nfcIsVirtual();
  btnNfcRead.disabled = true;
  log(virtual ? "正在读取虚拟卡（无需贴卡）…" : "请贴卡（卡若已在感应区，请先拿开 3 秒再贴一次）");
  try{
    AndroidNfc.startRead(JSON.stringify({ k8: k8, k9: k9 }));
  }catch(e){
    log("调用 NFC 失败：" + e.message);
    btnNfcRead.disabled = false;
  }
});
