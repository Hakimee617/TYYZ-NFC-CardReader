package top.tyyz2415.cardreader;

import android.nfc.Tag;
import android.nfc.tech.NfcA;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * NfcA 直通兜底（实验）：MifareClassic.get(tag) 返回 null 时，
 * 直接在 NfcA 上发 MIFARE 原生指令（0x60/0x61 认证、0x30 读、0xA0 写）。
 *
 * 是否可用取决于机身 NFC 控制器固件：部分 NXP 机型允许透明 Crypto1 认证，
 * 其余机型会在认证阶段返回失败（应用会如实回报状态）。仅在用户勾选时启用。
 */
public final class NfcAWriter {

    private static final int CMD_AUTH_A = 0x60;
    private static final int CMD_AUTH_B = 0x61;
    private static final int CMD_READ = 0x30;
    private static final int CMD_WRITE = (byte) 0xA0;

    private NfcAWriter() {
    }

    public static String apply(Tag tag, NfcWriter.Spec spec) {
        long t0 = System.currentTimeMillis();
        JSONObject out = new JSONObject();
        JSONObject targets = new JSONObject();
        JSONArray writes = new JSONArray();
        JSONArray errors = new JSONArray();
        JSONObject blocks = new JSONObject();
        NfcA na = null;
        boolean ok = true;

        try {
            out.put("dryRun", spec.dryRun);
            out.put("path", "NfcA");
            na = NfcA.get(tag);
            if (na == null) {
                out.put("ok", false);
                errors.put("不是 ISO14443-A 卡，NfcA 不可用");
                out.put("errors", errors);
                out.put("elapsedMs", System.currentTimeMillis() - t0);
                return out.toString();
            }
            na.connect();
            byte[] uid = tag.getId();
            if (uid == null || uid.length < 4) throw new Exception("读取 UID 失败");
            out.put("uid", Keys.toHex(uid));

            // ---------- 水控 2（Sector 4） ----------
            if (spec.w2Fen >= 0) {
                JSONObject t = new JSONObject();
                t.put("requested", spec.w2Fen);
                byte[] b16 = readSector4Block(na, uid, 16, errors);
                if (b16 == null) {
                    t.put("ok", false);
                    errors.put("S4 B16 读取失败（NfcA 直通认证被拒）");
                    ok = false;
                } else {
                    blocks.put("16", Keys.toHex(b16));
                    t.put("before", Water.parseWater2Fen(b16));
                    t.put("beforeValid", Water.water2SelfCheck(b16));
                    byte[] nb = Water.water2Block(spec.w2Fen, spec.b4, spec.b10, b16);
                    if (!Water.water2SelfCheck(nb)) {
                        t.put("ok", false);
                        errors.put("水控2 新块自检不通过，已拒写");
                        ok = false;
                    } else {
                        blocks.put("16", Keys.toHex(nb));
                        blocks.put("18", Keys.toHex(nb));
                        t.put("after", Water.parseWater2Fen(nb));
                        if (spec.dryRun) {
                            t.put("ok", true);
                        } else {
                            boolean w16 = writeSector4Block(na, uid, 16, nb, spec.verify, writes, errors);
                            boolean w18 = writeSector4Block(na, uid, 18, nb, spec.verify, writes, errors);
                            t.put("ok", w16 && w18);
                            if (!(w16 && w18)) ok = false;
                        }
                    }
                }
                targets.put("w2", t);
            }

            // ---------- 水控 1（Sector 9） ----------
            if (spec.w1Fen >= 0) {
                JSONObject t = new JSONObject();
                t.put("requested", spec.w1Fen);
                byte[] k9 = spec.k9;
                if (k9 == null && spec.k8 != null) k9 = Keys.xor6(spec.k8, Keys.T1);
                if (k9 == null) {
                    t.put("ok", false);
                    t.put("skipped", "缺少 S8/S9 密钥");
                    errors.put("水控1 需要 S8 或 S9 的 KeyA");
                    ok = false;
                } else {
                    byte[] b37 = readSector9Block(na, uid, k9, 37, errors);
                    if (b37 == null) {
                        t.put("ok", false);
                        errors.put("S9 B37 读取失败（NfcA 直通认证被拒）");
                        ok = false;
                    } else {
                        blocks.put("37", Keys.toHex(b37));
                        t.put("before", Water.parseWater1Fen(b37));
                        t.put("beforeValid", Water.water1SelfCheck(b37));
                        byte[] nb = Water.water1Block(spec.w1Fen);
                        blocks.put("37", Keys.toHex(nb));
                        blocks.put("38", Keys.toHex(nb));
                        t.put("after", Water.parseWater1Fen(nb));
                        if (spec.w1Fen > Water.W1_DEVICE_MAX_FEN) {
                            t.put("warn", "水控1 水机物理识别上限为 15.00 元");
                        }
                        if (spec.dryRun) {
                            t.put("ok", true);
                        } else {
                            boolean w37 = writeSector9Block(na, uid, k9, 37, nb, spec.verify, writes, errors);
                            boolean w38 = writeSector9Block(na, uid, k9, 38, nb, spec.verify, writes, errors);
                            t.put("ok", w37 && w38);
                            if (!(w37 && w38)) ok = false;
                        }
                    }
                }
                targets.put("w1", t);
            }

            out.put("ok", ok);
            out.put("targets", targets);
            out.put("writes", writes);
            out.put("blocks", blocks);
            out.put("errors", errors);
            out.put("elapsedMs", System.currentTimeMillis() - t0);
            return out.toString();
        } catch (Exception e) {
            try {
                out.put("ok", false);
                errors.put("NfcA 写卡异常：" + NfcReader.message(e));
                out.put("targets", targets);
                out.put("writes", writes);
                out.put("blocks", blocks);
                out.put("errors", errors);
                out.put("elapsedMs", System.currentTimeMillis() - t0);
            } catch (Exception ignored) {
            }
            return out.toString();
        } finally {
            try {
                if (na != null) na.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static byte[] readSector4Block(NfcA na, byte[] uid, int block, JSONArray errors) {
        try {
            if (auth(na, CMD_AUTH_A, block, Keys.deriveS4A(uid), uid)
                    || auth(na, CMD_AUTH_B, block, Keys.S4B, uid)) {
                return read(na, block);
            }
            errors.put("B" + block + " 认证失败（NfcA 直通）");
        } catch (Exception e) {
            errors.put("B" + block + " 读取异常：" + NfcReader.message(e));
        }
        return null;
    }

    private static boolean writeSector4Block(NfcA na, byte[] uid, int block, byte[] data,
                                            boolean verify, JSONArray writes, JSONArray errors) {
        return writeWithAuth(na, uid, block, data, Keys.deriveS4A(uid), Keys.S4B, verify, writes, errors);
    }

    private static byte[] readSector9Block(NfcA na, byte[] uid, byte[] k9, int block, JSONArray errors) {
        byte[] k9b = Keys.xor6(k9, Keys.T2);
        try {
            if (auth(na, CMD_AUTH_A, block, k9, uid) || auth(na, CMD_AUTH_B, block, k9b, uid)) {
                return read(na, block);
            }
            errors.put("B" + block + " 认证失败（NfcA 直通）");
        } catch (Exception e) {
            errors.put("B" + block + " 读取异常：" + NfcReader.message(e));
        }
        return null;
    }

    private static boolean writeSector9Block(NfcA na, byte[] uid, byte[] k9, int block, byte[] data,
                                            boolean verify, JSONArray writes, JSONArray errors) {
        return writeWithAuth(na, uid, block, data, k9, Keys.xor6(k9, Keys.T2), verify, writes, errors);
    }

    private static boolean writeWithAuth(NfcA na, byte[] uid, int block, byte[] data,
                                         byte[] keyA, byte[] keyB, boolean verify,
                                         JSONArray writes, JSONArray errors) {
        boolean wrote = false;
        String last = null;
        for (int pass = 0; pass < 2 && !wrote; pass++) {
            byte[] key = pass == 0 ? keyA : keyB;
            int cmd = pass == 0 ? CMD_AUTH_A : CMD_AUTH_B;
            if (key == null) continue;
            try {
                if (!auth(na, cmd, block, key, uid)) continue;
                write(na, block, data);
                wrote = true;
            } catch (Exception e) {
                last = NfcReader.message(e);
            }
        }
        boolean verified = wrote;
        if (wrote && verify) {
            try {
                verified = sameBlock(read(na, block), data);
            } catch (Exception e) {
                verified = false;
                last = NfcReader.message(e);
            }
        }
        JSONObject w = new JSONObject();
        try {
            w.put("block", block);
            w.put("ok", wrote && verified);
            w.put("path", "NfcA");
            w.put("verified", verify ? verified : null);
            if (last != null) w.put("error", last);
            writes.put(w);
        } catch (Exception ignored) {
        }
        if (!wrote) {
            try {
                errors.put("B" + block + " 写入失败（NfcA 直通）" + (last == null ? "" : "：" + last));
            } catch (Exception ignored) {
            }
        } else if (!verified) {
            try {
                errors.put("B" + block + " 写入后回读不一致（NfcA 直通）");
            } catch (Exception ignored) {
            }
        }
        return wrote && verified;
    }

    private static boolean auth(NfcA na, int cmd, int block, byte[] key, byte[] uid) throws Exception {
        byte[] frame = new byte[1 + 1 + 6 + 4];
        frame[0] = (byte) cmd;
        frame[1] = (byte) block;
        System.arraycopy(key, 0, frame, 2, 6);
        System.arraycopy(uid, 0, frame, 8, 4);
        byte[] resp = na.transceive(frame);
        return isOk(resp);
    }

    private static byte[] read(NfcA na, int block) throws Exception {
        byte[] resp = na.transceive(new byte[]{CMD_READ, (byte) block});
        if (resp == null || resp.length < 18 || !isOk(resp)) {
            throw new Exception("读块 " + block + " 状态异常");
        }
        byte[] data = new byte[16];
        System.arraycopy(resp, 0, data, 0, 16);
        return data;
    }

    private static void write(NfcA na, int block, byte[] data) throws Exception {
        byte[] frame = new byte[2 + 16];
        frame[0] = CMD_WRITE;
        frame[1] = (byte) block;
        System.arraycopy(data, 0, frame, 2, 16);
        byte[] resp = na.transceive(frame);
        if (!isOk(resp)) throw new Exception("写块 " + block + " 返回非 9000");
    }

    private static boolean isOk(byte[] resp) {
        if (resp == null || resp.length < 2) return false;
        int n = resp.length;
        return (resp[n - 2] & 0xFF) == 0x90 && (resp[n - 1] & 0xFF) == 0x00;
    }

    private static boolean sameBlock(byte[] a, byte[] b) {
        if (a == null || b == null || a.length != b.length) return false;
        for (int i = 0; i < a.length; i++) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }
}
