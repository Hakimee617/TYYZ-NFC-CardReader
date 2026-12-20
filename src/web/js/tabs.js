/* 页签切换 */
/* tabs */
document.querySelectorAll(".tab").forEach(t=>{
  t.addEventListener("click", ()=>{
    document.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));
    t.classList.add("active");
    const id = t.dataset.tab;
    document.getElementById("tab-reader").classList.toggle("hidden", id!=="reader");
    document.getElementById("tab-edit").classList.toggle("hidden", id!=="edit");
  });
});

