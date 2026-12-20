/* ================= 读卡页：下载最近读到的 dump ================= */
(function(){
  const btn = document.getElementById("btnDownloadDump");
  if(!btn) return;

  btn.addEventListener("click", () => {
    if(!lastReadDump){
      if(typeof log === "function") log("还没有可下载的数据：先读卡，或载入 dump");
      return;
    }
    const uid = Array.from(lastReadDump.slice(0,4))
      .map(b => b.toString(16).toUpperCase().padStart(2,"0")).join("");
    const name = "dump-" + (uid || "card") + ".dump";
    const blob = new Blob([lastReadDump], { type: "application/octet-stream" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    if(typeof log === "function") log("已下载 " + name);
  });
})();
