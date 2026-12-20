/* ================= 读卡页：底部十六进制显示（四列，只读） ================= */
const READER_HEX_HINTS = ["UID","卡面","钱包 A","钱包 B","水控2","","","","水控1关联","水控1","","","","","",""];

function renderReaderHex(){
  const el = document.getElementById("readerHex");
  if(!el) return;
  if(!lastReadDump){
    el.innerHTML = "";
    return;
  }
  const d = lastReadDump;
  let h = '<div class="hex-grid">';
  for(let s = 0; s < 16; s++){
    let rows = "";
    for(let b = 0; b < 4; b++){
      const off = s*64 + b*16;
      const data = d.slice(off, off + 16);
      const empty = !Array.from(data).some(v => v !== 0);
      let hex = "";
      for(let i = 0; i < 16; i++){
        hex += data[i].toString(16).toUpperCase().padStart(2,"0");
        if(i % 4 === 3 && i !== 15) hex += " ";
      }
      rows += `<div class="hex-block${empty ? " empty" : ""}"><span class="hex-block-name">B${b}</span><code class="hex-bytes">${hex}</code></div>`;
    }
    h += `<div class="hex-sector"><div class="hex-sector-head"><span>Sector ${s}</span><span>${READER_HEX_HINTS[s] || ""}</span></div>${rows}</div>`;
  }
  h += "</div>";
  el.innerHTML = h;
}
