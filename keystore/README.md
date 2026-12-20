# 签名信息

- keystore：`release.jks`（PKCS12）
- alias：`tyyz`
- storepass / keypass：`tyyz123456`
- 证书 DN：`CN=TYYZ, OU=ICSystem, O=TYYZ, L=CN, C=CN`
- v1 签名块名：`NFCWRITE`（`META-INF/NFCWRITE.SF`、`NFCWRITE.RSA`）
- 签名方案：v1 + v2 + v3，minSdk 21

与原 `base.apk` 的作者密钥（`META-INF/TYYZ.SF`）不同，因此：

> 安装新包前必须先卸载手机上的旧「TYYZ 读卡」，否则会报签名不一致。

同一台机器后续升级，只要继续用这个 keystore 签名即可直接覆盖安装。
