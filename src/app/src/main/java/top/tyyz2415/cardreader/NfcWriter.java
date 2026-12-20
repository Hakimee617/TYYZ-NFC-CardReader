package top.tyyz2415.cardreader;

import android.nfc.Tag;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 写卡（传输无关）：改水控 1（Sector 9）/ 水控 2（Sector 4）余额。
 *
 * 一次会话内完成「读当前块 → 重算校验与镜像块 → 认证 → 写块 → 回读校验」。
 * 只动余额相关数据块（B16/B18、B37/B38），不写尾块、不写 Sector 0。
 * 真机 NFC 与虚拟卡共用本类，区别只在 CardIo 实现。
 */
public class NfcWriter {

    /** 写卡请求参数（来自 JS 桥 window.AndroidNfc.startWrite(json)）。 */
    public static class Spec {
        public byte[] k8;
        public byte[] k9;
        /** 水控 1 目标余额（分），-1 = 不改。 */
        public int w1Fen = -1;
        /** 水控 2 目标余额（分），-1 = 不改。 */
        public int w2Fen = -1;
        /** 水控 2 交易次数 b4，-1 = 沿用卡上值。 */
        public int b4 = -1;
        /** 水控 2 计数 b10，-1 = 沿用卡上值。 */
        public int b10 = -1;
        public boolean dryRun = false;
        public boolean verify = true;
        public boolean rawNfcA = false;
        /** 期望 UID（上次读卡得到的 4 字节 hex），不一致则拒写，防止贴错卡。 */
        public String expectedUid;

        /** 通用块补丁：块号 → 16 字节 hex。密钥按扇区自动选择（S1-3 / S4 由 UID 推导）。 */
        public java.util.Map<Integer, String> patch = new java.util.LinkedHashMap<Integer, String>();

        /** 是否允许写尾块（默认禁止）。 */
        public boolean allowTrailer = false;

        public static Spec fromJson(String json) throws Exception {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            Spec s = new Spec();
            s.k8 = Keys.hexToBytes(o.optString("k8", ""), 6);
            s.k9 = Keys.hexToBytes(o.optString("k9", ""), 6);

            if (o.has("w1Fen") && !o.isNull("w1Fen")) {
                s.w1Fen = Water.clampFen(o.optInt("w1Fen", -1));
            } else if (o.has("w1") && !o.isNull("w1")) {
                s.w1Fen = Water.yuanToFen(String.valueOf(o.opt("w1")));
            } else if (o.has("w1Yuan") && !o.isNull("w1Yuan")) {
                s.w1Fen = Water.yuanToFen(o.optString("w1Yuan", ""));
            }
            if (o.has("w2Fen") && !o.isNull("w2Fen")) {
                s.w2Fen = Water.clampFen(o.optInt("w2Fen", -1));
            } else if (o.has("w2") && !o.isNull("w2")) {
                s.w2Fen = Water.yuanToFen(String.valueOf(o.opt("w2")));
            } else if (o.has("w2Yuan") && !o.isNull("w2Yuan")) {
                s.w2Fen = Water.yuanToFen(o.optString("w2Yuan", ""));
            }
            if (o.has("b4") && !o.isNull("b4")) {
                s.b4 = Math.max(-1, Math.min(255, o.optInt("b4", -1)));
            }
            if (o.has("b10") && !o.isNull("b10")) {
                Object raw = o.opt("b10");
                int v = -1;
                if (raw instanceof Number) {
                    v = ((Number) raw).intValue();
                } else {
                    String t = String.valueOf(raw).trim();
                    try {
                        v = Integer.parseInt(t, 16);
                    } catch (NumberFormatException ignored) {
                        v = -1;
                    }
                }
                s.b10 = Math.max(-1, Math.min(255, v));
            }
            s.dryRun = o.optBoolean("dryRun", false);
            s.verify = o.optBoolean("verify", true);
            s.rawNfcA = o.optBoolean("rawNfcA", false);
            s.expectedUid = normalizeHex(o.optString("expectedUid", ""));
            s.allowTrailer = o.optBoolean("allowTrailer", false);
            JSONObject patchObj = o.optJSONObject("patch");
            if (patchObj != null) {
                java.util.Iterator<String> keys = patchObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    try {
                        int block = Integer.parseInt(k.trim());
                        s.patch.put(Integer.valueOf(block), patchObj.optString(k, ""));
                    } catch (NumberFormatException ignored) {
                    }
                }
            }
            return s;
        }

        private static String normalizeHex(String s) {
            if (s == null) return null;
            String t = s.replaceAll("[^0-9a-fA-F]", "").toUpperCase();
            return t.length() == 0 ? null : t;
        }
    }

    /** 真机入口：M1 可用则走 MifareClassic，否则按需尝试 NfcA 直通。 */
    public String apply(Tag tag, Spec spec) {
        MifareClassicIo io = MifareClassicIo.open(tag);
        if (io == null) {
            if (spec.rawNfcA) return NfcAWriter.apply(tag, spec);
            JSONObject out = new JSONObject();
            JSONArray errors = new JSONArray();
            try {
                out.put("ok", false);
                out.put("source", "nfc");
                errors.put("机身 NFC 不支持 MIFARE Classic（MifareClassic.get 返回 null）；"
                        + "可尝试勾选「NfcA 直通（实验）」再贴卡一次");
                out.put("errors", errors);
            } catch (Exception ignored) {
            }
            return out.toString();
        }
        try {
            return apply(io, spec);
        } finally {
            io.close();
        }
    }

    /** 传输无关入口：真机 / 虚拟卡共用。 */
    public String apply(CardIo io, Spec spec) {
        long t0 = System.currentTimeMillis();
        JSONObject out = new JSONObject();
        JSONObject targets = new JSONObject();
        JSONArray writes = new JSONArray();
        JSONArray errors = new JSONArray();
        JSONObject blocksOut = new JSONObject();
        boolean ok = true;

        try {
            out.put("dryRun", spec.dryRun);
            out.put("source", io.kind());
            if (spec.w1Fen < 0 && spec.w2Fen < 0 && spec.patch.isEmpty()) {
                out.put("ok", false);
                errors.put("没有指定要修改的目标（w1Fen / w2Fen 均为空）");
                out.put("errors", errors);
                out.put("elapsedMs", System.currentTimeMillis() - t0);
                return out.toString();
            }

            byte[] uid = io.uid();
            if (uid == null || uid.length < 4) throw new Exception("读取 UID 失败");
            String uidHex = Keys.toHex(uid);
            out.put("uid", uidHex);

            if (spec.expectedUid != null && !spec.expectedUid.equalsIgnoreCase(uidHex)) {
                out.put("ok", false);
                errors.put("卡片 UID 与上次读卡不一致（读到 " + uidHex + "，期望 " + spec.expectedUid
                        + "），已停止以免写错卡");
                out.put("errors", errors);
                out.put("elapsedMs", System.currentTimeMillis() - t0);
                return out.toString();
            }

            byte[] k4a = Keys.deriveS4A(uid);
            byte[] k4b = Keys.S4B;

            // ---------- 水控 2（Sector 4） ----------
            if (spec.w2Fen >= 0) {
                JSONObject t = new JSONObject();
                t.put("requested", spec.w2Fen);
                if (!io.auth(4, k4a, k4b)) {
                    t.put("ok", false);
                    errors.put("S4 认证失败（KeyA=04||~UID||81 / KeyB 常量均失败）");
                    ok = false;
                } else {
                    byte[] b16 = readSafe(io, 16);
                    byte[] b18 = readSafe(io, 18);
                    if (b16 == null) {
                        t.put("ok", false);
                        errors.put("S4 B16 读取失败，无法确定当前余额与保留字段");
                        ok = false;
                    } else {
                        int before = Water.parseWater2Fen(b16);
                        boolean beforeValid = Water.water2SelfCheck(b16);
                        blocksOut.put("16", Keys.toHex(b16));
                        if (b18 != null) blocksOut.put("18", Keys.toHex(b18));
                        t.put("before", before);
                        t.put("beforeValid", beforeValid);
                        t.put("beforeRaw", Keys.toHex(b16));

                        byte[] nb = Water.water2Block(spec.w2Fen, spec.b4, spec.b10, b16);
                        if (!Water.water2SelfCheck(nb)) {
                            t.put("ok", false);
                            errors.put("水控2 新块自检不通过，已拒写（内部错误，请反馈）");
                            ok = false;
                        } else {
                            t.put("after", Water.parseWater2Fen(nb));
                            blocksOut.put("16", Keys.toHex(nb));
                            blocksOut.put("18", Keys.toHex(nb));
                            if (spec.dryRun) {
                                t.put("ok", true);
                            } else if (sameBlock(b16, nb) && (b18 == null || sameBlock(b18, nb))) {
                                t.put("ok", true);
                                t.put("note", "余额与目标一致，跳过写入");
                            } else {
                                boolean w16 = writeAndVerify(io, 4, k4a, k4b, 16, nb, spec.verify, writes, errors);
                                boolean w18 = writeAndVerify(io, 4, k4a, k4b, 18, nb, spec.verify, writes, errors);
                                t.put("ok", w16 && w18);
                                if (!(w16 && w18)) {
                                    ok = false;
                                    errors.put("S4 写入未全部成功（B16=" + okText(w16) + "，B18=" + okText(w18) + "）");
                                }
                            }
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
                    errors.put("水控1 需要 S8 或 S9 的 KeyA：请在「水控1 密钥」里填写 12 位十六进制");
                    ok = false;
                } else {
                    byte[] k9b = Keys.xor6(k9, Keys.T2);
                    if (!io.auth(9, k9, k9b)) {
                        t.put("ok", false);
                        errors.put("S9 认证失败（KeyA / KeyA^T2 均失败）");
                        ok = false;
                    } else {
                        byte[] b37 = readSafe(io, 37);
                        byte[] b38 = readSafe(io, 38);
                        if (b37 == null) {
                            t.put("ok", false);
                            errors.put("S9 B37 读取失败");
                            ok = false;
                        } else {
                            int before = Water.parseWater1Fen(b37);
                            blocksOut.put("37", Keys.toHex(b37));
                            if (b38 != null) blocksOut.put("38", Keys.toHex(b38));
                            t.put("before", before);
                            t.put("beforeValid", Water.water1SelfCheck(b37));
                            byte[] nb = Water.water1Block(spec.w1Fen);
                            t.put("after", Water.parseWater1Fen(nb));
                            blocksOut.put("37", Keys.toHex(nb));
                            blocksOut.put("38", Keys.toHex(nb));
                            if (spec.w1Fen > Water.W1_DEVICE_MAX_FEN) {
                                t.put("warn", "水控1 水机物理识别上限为 15.00 元，超过可能被判非法数据（Er-22）");
                            }
                            if (spec.w1Fen == 0) {
                                t.put("warn", "余额 0 会让水机报 Er-0b（金额为0）");
                            }
                            if (spec.dryRun) {
                                t.put("ok", true);
                            } else if (sameBlock(b37, nb) && (b38 == null || sameBlock(b38, nb))) {
                                t.put("ok", true);
                                t.put("note", "余额与目标一致，跳过写入");
                            } else {
                                boolean w37 = writeAndVerify(io, 9, k9, k9b, 37, nb, spec.verify, writes, errors);
                                boolean w38 = writeAndVerify(io, 9, k9, k9b, 38, nb, spec.verify, writes, errors);
                                t.put("ok", w37 && w38);
                                if (!(w37 && w38)) {
                                    ok = false;
                                    errors.put("S9 写入未全部成功（B37=" + okText(w37) + "，B38=" + okText(w38) + "）");
                                }
                            }
                        }
                    }
                }
                targets.put("w1", t);
            }

            // ---------- 通用块补丁（免密钥扇区 S1-3 / S4 由 UID 推导） ----------
            if (!spec.patch.isEmpty()) {
                JSONArray patchArr = new JSONArray();
                out.put("patch", patchArr);
                for (java.util.Map.Entry<Integer, String> e : spec.patch.entrySet()) {
                    int block = e.getKey().intValue();
                    JSONObject row = new JSONObject();
                    row.put("block", block);
                    byte[] data = Keys.hexToBytes(e.getValue(), 16);
                    String bad = null;
                    if (data == null) {
                        bad = "hex 需要 32 位（16 字节）";
                    } else if (block < 0 || block > 63) {
                        bad = "块号越界";
                    } else if (block == 0) {
                        bad = "不写厂商块 B0（会改 UID）";
                    } else if (block % 4 == 3 && !spec.allowTrailer) {
                        bad = "默认不写尾块（如需请显式 allowTrailer）";
                    }
                    if (bad != null) {
                        row.put("ok", false);
                        row.put("error", bad);
                        patchArr.put(row);
                        errors.put("B" + block + "：" + bad);
                        ok = false;
                        continue;
                    }
                    int sector = block / 4;
                    byte[][] keys = sectorKeys(sector, uid, spec);
                    if (keys == null) {
                        row.put("ok", false);
                        row.put("error", "扇区 " + sector + " 需要外部密钥（S8/S9）");
                        patchArr.put(row);
                        errors.put("B" + block + "：扇区 " + sector + " 缺少密钥");
                        ok = false;
                        continue;
                    }
                    boolean written = writeAndVerify(io, sector, keys[0], keys[1], block, data, spec.verify, writes, errors);
                    row.put("ok", written);
                    row.put("sector", sector);
                    blocksOut.put(String.valueOf(block), Keys.toHex(data));
                    patchArr.put(row);
                    if (!written) ok = false;
                }
            }

            out.put("ok", ok);
            out.put("targets", targets);
            out.put("writes", writes);
            out.put("blocks", blocksOut);
            out.put("errors", errors);
            out.put("elapsedMs", System.currentTimeMillis() - t0);
            return out.toString();
        } catch (Exception e) {
            try {
                out.put("ok", false);
                errors.put("写卡异常：" + NfcReader.message(e));
                out.put("targets", targets);
                out.put("writes", writes);
                out.put("blocks", blocksOut);
                out.put("errors", errors);
                out.put("elapsedMs", System.currentTimeMillis() - t0);
            } catch (Exception ignored) {
            }
            return out.toString();
        }
    }

    private static String okText(boolean b) {
        return b ? "成功" : "失败";
    }

    private static boolean sameBlock(byte[] a, byte[] b) {
        if (a == null || b == null || a.length != b.length) return false;
        for (int i = 0; i < a.length; i++) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }

    /** 按扇区挑选认证密钥：S1-3 / S4 免外部密钥，S8/S9 用传入或推导的 KeyA。 */
    static byte[][] sectorKeys(int sector, byte[] uid, Spec spec) {
        if (sector >= 1 && sector <= 3) {
            byte[] k = Keys.deriveS123(uid);
            return new byte[][]{k, k};
        }
        if (sector == 4) {
            return new byte[][]{Keys.deriveS4A(uid), Keys.S4B};
        }
        if (sector == 8) {
            if (spec.k8 == null) return null;
            return new byte[][]{spec.k8, Keys.xor6(spec.k8, Keys.T2)};
        }
        if (sector == 9) {
            byte[] k9 = spec.k9;
            if (k9 == null && spec.k8 != null) k9 = Keys.xor6(spec.k8, Keys.T1);
            if (k9 == null) return null;
            return new byte[][]{k9, Keys.xor6(k9, Keys.T2)};
        }
        return new byte[][]{Keys.DEFAULT_KEY, Keys.DEFAULT_KEY};
    }

    static byte[] readSafe(CardIo io, int block) {
        try {
            byte[] d = io.readBlock(block);
            return (d != null && d.length == 16) ? d : null;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * 认证（KeyA → KeyB）→ 写块 → 回读校验。
     */
    private static boolean writeAndVerify(CardIo io, int sector, byte[] keyA, byte[] keyB,
                                         int block, byte[] data, boolean verify,
                                         JSONArray writes, JSONArray errors) {
        JSONObject w = new JSONObject();
        String mode = null;
        boolean wrote = false;
        String lastError = null;

        if (!io.auth(sector, keyA, keyB)) {
            lastError = "认证失败（KeyA/KeyB）";
        } else {
            mode = io.authMode();
            try {
                io.writeBlock(block, data);
                wrote = true;
            } catch (Exception e) {
                lastError = NfcReader.message(e);
            }
        }

        boolean verifiedOk = wrote;
        if (wrote && verify) {
            byte[] back = readSafe(io, block);
            verifiedOk = sameBlock(back, data);
            if (!verifiedOk) lastError = "回读不一致";
        }

        try {
            w.put("block", block);
            w.put("ok", wrote && verifiedOk);
            w.put("mode", mode == null ? "—" : mode);
            w.put("verified", verify ? verifiedOk : null);
            if (lastError != null) w.put("error", lastError);
            writes.put(w);
        } catch (Exception ignored) {
        }
        if (!wrote) {
            try {
                errors.put("B" + block + " 写入失败" + (lastError == null ? "" : "：" + lastError));
            } catch (Exception ignored) {
            }
        } else if (!verifiedOk) {
            try {
                errors.put("B" + block + " 写入后回读不一致（卡可能被移开，或访问位不允许写）");
            } catch (Exception ignored) {
            }
        }
        return wrote && verifiedOk;
    }
}
