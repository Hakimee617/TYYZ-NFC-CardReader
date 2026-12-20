/* PN532 串口协议（Web Serial） */
/* ================= PN532 + Web Serial ================= */
const logEl = document.getElementById("log");
function log(msg){
  const t = new Date().toLocaleTimeString();
  logEl.textContent += `[${t}] ${msg}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

function buildFrame(cmd){
  const len = cmd.length + 1;
  const lcs = (0x100 - (len & 0xFF)) & 0xFF;
  const body = [0xD4, ...cmd];
  let sum = 0; for(const b of body) sum = (sum+b)&0xFF;
  const dcs = (0x100 - sum) & 0xFF;
  return new Uint8Array([0x00,0x00,0xFF,len,lcs,...body,dcs,0x00]);
}

class Pn532 {
  constructor(port, baud){ this.port=port; this.baud=baud; this.buf=[]; this.reader=null; this.writer=null; }
  async open(){
    await this.port.open({ baudRate: this.baud });
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
  }
  async close(){
    try{ if(this.reader) await this.reader.cancel(); }catch(e){}
    try{ if(this.reader) this.reader.releaseLock(); }catch(e){}
    try{ if(this.writer) this.writer.releaseLock(); }catch(e){}
    this.reader=null; this.writer=null;
    try{ await this.port.close(); }catch(e){}
  }
  async writeBytes(arr){ await this.writer.write(new Uint8Array(arr)); }
  _parse(){
    let i = 0;
    while(i+2 < this.buf.length && !(this.buf[i]===0x00 && this.buf[i+1]===0x00 && this.buf[i+2]===0xFF)) i++;
    if(i>0) this.buf.splice(0,i);
    if(this.buf.length < 6) return null;
    const len = this.buf[3];
    if(len === 0 && this.buf[4] === 0xFF){ this.buf.splice(0,6); return { ack:true }; }
    const total = 7 + len;
    if(this.buf.length < total) return null;
    const frame = this.buf.splice(0,total);
    const body = frame.slice(5, 5+len);
    return { tfi: body[0], cmd: body[1], data: Array.from(body.slice(2)) };
  }
  async _chunk(ms){
    return Promise.race([ this.reader.read(), new Promise(res=>setTimeout(()=>res(null), ms)) ]);
  }
  async readFrame(timeout=1500){
    const deadline = Date.now()+timeout;
    while(Date.now() < deadline){
      const f = this._parse(); if(f) return f;
      const r = await this._chunk(Math.max(30, deadline-Date.now()));
      if(r === null) continue;
      if(r.done) throw new Error("串口已关闭");
      for(const b of (r.value||[])) this.buf.push(b);
    }
    throw new Error("等待 PN532 响应超时");
  }
  async drain(ms=100){
    const deadline = Date.now()+ms;
    while(Date.now() < deadline){
      const r = await this._chunk(20);
      if(r && r.value) for(const b of r.value) this.buf.push(b);
      this._parse();
    }
    this.buf.length = 0;
  }
  async cmd(cmd, timeout=1500){
    await this.writeBytes(buildFrame(cmd));
    while(true){
      const f = await this.readFrame(timeout);
      if(f.ack) continue;
      if(f.cmd === cmd[0]+1) return f.data;
    }
  }
}

async function hardReset(p){
  const wake = [0x55,0x55,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
  await p.writeBytes(wake);
  await new Promise(r=>setTimeout(r,150));
  await p.drain(150);
}
async function slowWake(p){
  const seq = [0x55,0x55,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
  for(const b of seq){ await p.writeBytes([b]); await new Promise(r=>setTimeout(r,2)); }
  await new Promise(r=>setTimeout(r,200));
}

/* 打开串口（带 DTR/RTS、唤醒方式） */
async function openPn(p, baud, opts){
  opts = opts || {};
  const inst = new Pn532(p, baud);
  try{
    await inst.open();
  }catch(e){
    if(/already open/i.test(String(e.message))){
      try{ await p.close(); }catch(_){}
      await new Promise(r=>setTimeout(r,300));
      await inst.open();
    }else throw e;
  }
  if(p.setSignals){
    try{ await p.setSignals({ dataTerminalReady: !!opts.dtr, requestToSend: !!opts.rts }); }catch(e){}
  }
  await new Promise(r=>setTimeout(r, 450));
  if(opts.wake === "slow") await slowWake(inst);
  else if(opts.wake) await hardReset(inst);
  return inst;
}

async function listPassive(p){
  const d = await p.cmd([0x4A,0x01,0x00], 900);
  // cmd() 去掉 D5 4B 后：d[0]=NbTg d[1]=Tg d[2..3]=SENS_RES d[4]=SEL_RES d[5]=UIDLen d[6..]=UID
  if(!d || d[0] === 0) return null;
  const uidLen = d[5];
  return { tg: d[1], atqa:[d[2],d[3]], sak: d[4], uid: d.slice(6, 6+uidLen) };
}

async function exchange(p, tg, data){
  const d = await p.cmd([0x40, tg, ...data], 2500);
  return { status: d[0], data: d.slice(1) };
}
async function authKeyA(p, tg, block, key, uid){
  const r = await exchange(p, tg, [0x60, block, ...key, ...uid]);
  return r.status === 0x00;
}
async function readBlock(p, tg, block){
  const r = await exchange(p, tg, [0x30, block]);
  if(r.status !== 0x00 || r.data.length < 16){
    throw new Error("读块 " + block + " 失败 status=0x" + (r.status||0).toString(16));
  }
  return r.data.slice(0,16);
}

async function authKeyB(p, tg, block, key, uid){
  const r = await exchange(p, tg, [0x61, block, ...key, ...uid]);
  return r.status === 0x00;
}

async function writeBlockEx(p, tg, block, data){
  const r = await exchange(p, tg, [0xA0, block, ...data]);
  return { ok: r.status === 0x00, status: r.status };
}
async function writeBlock(p, tg, block, data){
  return (await writeBlockEx(p, tg, block, data)).ok;
}
