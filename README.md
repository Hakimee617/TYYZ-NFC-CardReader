# TYYZ 读卡 · 手机 NFC 读写水控余额

在 [ALRCMt/TYYZ-ICSystemAnalysis](https://github.com/ALRCMt/TYYZ-ICSystemAnalysis) 的安卓「TYYZ 读卡」基础上重建的安卓 App：
保留网页解析 / dump 编辑 / 桌面 PN532 写卡，新增**手机自带 NFC 直接修改水控1 / 水控2 余额**，没有 NFC 时用**虚拟卡**跑同一条通路。

> 当前版本 **v1.4**（`1.4-nfcwrite`），安装包见 [dist/TYYZ-cardreader-1.4.apk](dist/TYYZ-cardreader-1.4.apk)。

## 功能

- **手机 NFC 读卡**：`MifareClassic` 读 Sector 0、1–3、4（密钥由 UID 推导）、8–9（需外部 KeyA）；页面展示 UID、卡面、消费钱包、水控1、水控2，可下载 dump。
- **手机 NFC 写水控余额**：填目标金额 → 一次贴卡完成「读当前块 → 重算校验与镜像块 → 认证 → 写块 → 回读校验」。
  - 水控1（Sector 9，B37/B38 镜像）：自动重算 CRC‑16‑CCITT ^ 0x20F5
  - 水控2（Sector 4，B16/B18 镜像）：自动重算 b0/b1/b5/b15，保留 b6–b9/b12/b14 等未知字节
  - 写前自检；UID 与上次读卡不一致时拒写（防贴错卡）
- **虚拟卡**：用 1024 字节 dump 当卡（`CardIo` 抽象，真机 NFC 与虚拟卡共用同一份 `NfcReader` / `NfcWriter`）。无 NFC 的模拟器（MuMu）也能读、改、写，并可导入 / 导出 `.dump`。
- **免密钥扇区写入**：消费钱包 S2/S3 的密钥 = f(UID)，水控2 S4 的密钥 = `04‖~UID‖81` + 常量 → 手机上不填任何密钥即可写；改完钱包后可去圈存机「消费→水控1」把钱搬进水控1。
- **设备内自检**：`adb shell am start -n top.tyyz2415.cardreader/.MainActivity --ez selftest true` → logcat `SELFTEST PASS`（11 项）。
- 原有的桌面 PN532 / Web Serial 写卡、dump 编辑表单、密钥互转等全部保留。

## 截图（MuMu 模拟器，虚拟卡）

| 读卡 / 写余额面板 | 写入完成 |
|---|---|
| ![panel](docs/mumu-1.png) | ![done](docs/mumu-2.png) |

| 编辑页 | 免密钥扇区写入按钮 |
|---|---|
| ![edit](docs/mumu-3.png) | ![patch](docs/mumu-4.png) |

## 安装

1. 手机上先卸载旧的「TYYZ 读卡」（签名密钥不同，覆盖安装会报签名不一致）。
2. 安装 [dist/TYYZ-cardreader-1.4.apk](dist/TYYZ-cardreader-1.4.apk)（Android 5.0+，包名 `top.tyyz2415.cardreader`，versionCode 10）。
3. 打开后「卡片来源」默认**自动**：有 NFC 用手机 NFC，没有 NFC 自动落到虚拟卡。

> 仓库不分发签名私钥与原始 `base.apk`。本地重新构建时，从上游发布页取原版 APK 改名 `base.apk` 放根目录即可（`keystore/release.jks` 不存在时 `build.ps1` 会自动生成）。

## 使用（真机）

1. 「水控1 密钥」填 S8 **或** S9 的 KeyA（12 位 hex，填一个即可，另一边由 T1 推出；**水控2 不需要**）。
2. 点「手机 NFC 读卡」→ 贴卡。
3. 「手机 NFC 读 / 写余额」面板填目标金额（留空 = 该项不改）：水控1 0–15.00 元、水控2 0–655.35 元。
4. 可先勾「试运行（只算不写）」贴卡验证；确认后**取消勾选**，点「写入水控余额」→ 贴卡 → 看到「写入完成 · 手机 NFC」。
5. 插卡到水机核对金额。

> **贴卡时机**：Android reader mode 只在「卡进入感应场」时回调一次。v1.4 起每次点按钮都会自动重新布防（disable → 250ms → enable），卡一直贴着也能触发；
> 若仍超时，把卡拿开 3 秒再点按钮，然后 1–2 秒内贴回。切后台不再丢待执行操作（保留 10 分钟）。

## 水控1 没有密钥怎么办

Sector 9 的写入在协议上必须先通过 Crypto1 认证；不知道 KeyA/KeyB 时任何读卡器都写不了 S9。但让「水控余额」变多还有三条**不需要 S8/S9 密钥**的路：

| 路线 | 做法 | 限制 |
|---|---|---|
| ① 水控2（S4） | KeyA=`04‖~UID‖81`、KeyB 常量，App 直接写 | 水机得是水控2 |
| ② 消费钱包（S2/S3） | UID 派生密钥，手机改钱包 → 圈存机「消费→水控1」 | 每次 ≤15 元 |
| ③ 水控2 → 水控1 | 手机把 S4 写成 ≤655.35 → 圈存机「水控2→水控1」 | 每次 ≤15 元 |

要直接写 S9，只能先拿密钥：PCR532 的 mfoc 外部密钥库（项目实测 15–20 分钟/卡命中），或读卡板 SPI / 水控机 SWD 等硬件侧路线。详见 [使用与构建说明.md](使用与构建说明.md)。

## 目录

```
src/app/            安卓 Java 源码（MainActivity / CardIo / MifareClassicIo / VirtualCardIo /
                    NfcReader / NfcWriter / NfcAWriter / Water / Keys / SelfTest）
src/web/            网页（index.html + js + css，含 nfc-write.js / nfc-patch.js）
tests/              ChecksTest.java（算法）、VCardTest.java（虚拟卡 JVM 测试）、
                    js-harness.mjs（JS↔Java 对照）、apk-verify.mjs（APK 静态验收）、fixtures/demo.dump
tools/pack.mjs      以 base.apk 为容器重打包（保留 Manifest/资源）
tools/strip_methodparameters.mjs  去掉 JDK 25 才写的属性，兼容 d8 34
docs/               截图、演示卡 dump、上游 README
build.ps1           一键构建（下载 SDK → 编译 → dex → 重打包 → 对齐 → 签名 → 测试→ 验收）
dist/               发布用 APK
解析报告.md          原始 base.apk 与源码包的结构解析、扇区算法
使用与构建说明.md     安装 / 用法 / 排障 / 重建 / 边界
验收记录-v1.2.md     离线套件与 MuMu 实机验收记录
```

## 构建

依赖：Node.js 18+、JDK 17+（25 亦可）、PowerShell。首次构建联网下载 build‑tools 34 与 platform‑34 的 `android.jar`（约 120 MB，含 SHA1 校验）。

```powershell
# base.apk 放根目录；keystore 可自行生成（build.ps1 会在缺失时 keytool 生成）
pwsh -File build.ps1
```

流程：`javac --release 8` → 去 `MethodParameters` → `d8` → 4 套测试（算法 26 / JS 对照 38 / 虚拟卡 JVM 20 / APK 静态 49）→ 以 base.apk 为容器重打包（`AndroidManifest.xml` 与 `resources.arsc` 逐字节保留）→ `zipalign` → `apksigner`(v1+v2+v3) → 验收。

## 已知边界

- 真机写卡要求手机 NFC 支持 MIFARE Classic（`MifareClassic.get(tag)` 非空）；不支持时可用「NfcA 直通（实验）」兜底。
- 虚拟卡不模拟 Crypto1 密码学，只比对尾块密钥 / 访问位，用于验证业务字段与校验算法；输出的是 dump，需要 PN532 或真机 NFC 烧回实体卡。
- 只改水控余额数据块（B16/B18、B37/B38）与免密钥扇区；不改 Sector 8 绑定数据，不改卡号/姓名。
- 不是所有校园卡系统都适用；请只对自己的卡、在允许的范围内使用。

## 致谢与许可

- 上游：[ALRCMt/TYYZ-ICSystemAnalysis](https://github.com/ALRCMt/TYYZ-ICSystemAnalysis)（AGPL‑3.0）——扇区结构分析、网页版工具、安卓只读版、演示 dump 均来自该项目。
- 本仓库是以上游代码为基础的重建与扩展，遵循 **GNU Affero General Public License v3.0**，见 [LICENSE](LICENSE)。
- 仅供学习与交流，请遵守法律法规与校规，不要用于非法用途。
