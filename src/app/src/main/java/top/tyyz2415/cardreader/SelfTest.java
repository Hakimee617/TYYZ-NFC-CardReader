package top.tyyz2415.cardreader;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

/**
 * 设备内自检：用内置演示卡跑完整的「读 → 改水控余额 → 写 → 回读 → 落盘」链路。
 *
 * 触发方式（无需 NFC，MuMu / 真机均可）：
 *   adb shell am start -n top.tyyz2415.cardreader/.MainActivity --ez selftest true
 * 结果：logcat 标签 TYYZ_SELFTEST，最后一行 SELFTEST PASS / SELFTEST FAIL。
 */
public final class SelfTest {

    public static final String TAG = "TYYZ_SELFTEST";

    private SelfTest() {
    }

    public static String run(Context ctx) {
        int pass = 0;
        int fail = 0;
        StringBuilder report = new StringBuilder();

        try {
            byte[] demo = VirtualCardIo.readAsset(ctx, "demo.dump");
            if (demo == null) {
                Log.e(TAG, "FAIL 缺少 assets/demo.dump");
                return "SELFTEST FAIL 缺少 assets/demo.dump";
            }
            pass++;
            Log.i(TAG, "ok   assets/demo.dump 1024 字节");

            byte[] k8 = Keys.hexToBytes("B4F230555FB9", 6);
            byte[] k9 = Keys.hexToBytes("B4F310555FBD", 6);

            // ---------- 1. 读 ----------
            VirtualCardIo io = VirtualCardIo.fromBytes(demo);
            String readJson = new NfcReader().read(io, k8, k9);
            JSONObject rd = new JSONObject(readJson);
            String uid = rd.optString("uid", "");
            boolean readOk = "3779F969".equals(uid.toUpperCase())
                    && rd.getJSONObject("blocks").has("16")
                    && rd.getJSONObject("blocks").has("37")
                    && Water.parseWater2Fen(Keys.hexToBytes(rd.getJSONObject("blocks").getString("16"), 16)) == 1500
                    && Water.parseWater1Fen(Keys.hexToBytes(rd.getJSONObject("blocks").getString("37"), 16)) == 1500;
            if (readOk) { pass++; Log.i(TAG, "ok   虚拟卡读卡 UID=" + uid + " 水控1/2 均 1500 分"); }
            else { fail++; Log.e(TAG, "FAIL 读卡结果异常：" + readJson); }

            // ---------- 2. 写水控2 = 6.00 / 水控1 = 12.34 ----------
            NfcWriter.Spec spec = new NfcWriter.Spec();
            spec.k8 = k8;
            spec.k9 = k9;
            spec.w2Fen = 600;
            spec.w1Fen = 1234;
            spec.verify = true;
            spec.expectedUid = uid;
            String writeJson = new NfcWriter().apply(io, spec);
            JSONObject wj = new JSONObject(writeJson);
            boolean writeOk = wj.optBoolean("ok", false) && wj.optBoolean("dryRun", true) == false;
            if (writeOk) { pass++; Log.i(TAG, "ok   写入 B16/B18/B37/B38，耗时 " + wj.optInt("elapsedMs") + "ms"); }
            else { fail++; Log.e(TAG, "FAIL 写入失败：" + writeJson); }

            int writeBlocksOk = 0;
            for (int i = 0; i < wj.getJSONArray("writes").length(); i++) {
                JSONObject w = wj.getJSONArray("writes").getJSONObject(i);
                if (w.optBoolean("ok", false) && w.optInt("block") >= 0) writeBlocksOk++;
            }
            if (writeBlocksOk == 4) { pass++; Log.i(TAG, "ok   4 个块全部写入并回读校验通过"); }
            else { fail++; Log.e(TAG, "FAIL 实际写入块数 " + writeBlocksOk + "（期望 4）"); }

            // ---------- 3. 虚拟卡落盘内容校验 ----------
            byte[] dump = io.getDump();
            byte[] b16 = slice(dump, 16), b18 = slice(dump, 18), b37 = slice(dump, 37), b38 = slice(dump, 38);
            boolean mirror12 = Keys.toHex(b16).equals(Keys.toHex(b18));
            boolean mirror13 = Keys.toHex(b37).equals(Keys.toHex(b38));
            boolean check12 = Water.water2SelfCheck(b16);
            boolean check13 = Water.water1SelfCheck(b37);
            boolean value12 = Water.parseWater2Fen(b16) == 600;
            boolean value13 = Water.parseWater1Fen(b37) == 1234;
            if (mirror12 && mirror13 && check12 && check13 && value12 && value13) {
                pass++;
                Log.i(TAG, "ok   结果块：B16=B18 " + Keys.toHex(b16) + " / B37=B38 " + Keys.toHex(b37));
            } else {
                fail++;
                Log.e(TAG, "FAIL 结果块异常 mirror=" + mirror12 + "/" + mirror13
                        + " check=" + check12 + "/" + check13
                        + " value=" + value12 + "/" + value13
                        + " B16=" + Keys.toHex(b16) + " B37=" + Keys.toHex(b37));
            }

            // ---------- 4. 读回一致 ----------
            JSONObject rd2 = new JSONObject(new NfcReader().read(io, k8, k9));
            boolean rb = Water.parseWater2Fen(Keys.hexToBytes(rd2.getJSONObject("blocks").getString("16"), 16)) == 600
                    && Water.parseWater1Fen(Keys.hexToBytes(rd2.getJSONObject("blocks").getString("37"), 16)) == 1234;
            if (rb) { pass++; Log.i(TAG, "ok   重新读卡结果与写入一致（600 / 1234 分）"); }
            else { fail++; Log.e(TAG, "FAIL 重新读卡结果不一致：" + rd2); }

            // ---------- 5. 贴错卡保护 ----------
            VirtualCardIo io2 = VirtualCardIo.fromBytes(demo);
            NfcWriter.Spec wrong = new NfcWriter.Spec();
            wrong.w2Fen = 100;
            wrong.expectedUid = "AABBCCDD";
            JSONObject wj2 = new JSONObject(new NfcWriter().apply(io2, wrong));
            boolean guarded = !wj2.optBoolean("ok", true)
                    && wj2.toString().contains("UID 与上次读卡不一致");
            if (guarded) { pass++; Log.i(TAG, "ok   UID 不一致时拒写"); }
            else { fail++; Log.e(TAG, "FAIL UID 保护未生效：" + wj2); }

            // ---------- 6. 扇区只读（模拟访问位锁定） ----------
            VirtualCardIo io3 = VirtualCardIo.fromBytes(demo);
            io3.setReadOnlySector(9);
            NfcWriter.Spec ro = new NfcWriter.Spec();
            ro.w1Fen = 1000;
            ro.k9 = k9;
            JSONObject wj3 = new JSONObject(new NfcWriter().apply(io3, ro));
            boolean roEx = !wj3.optBoolean("ok", true) && wj3.toString().contains("只允许读");
            if (roEx) { pass++; Log.i(TAG, "ok   S9 只读时写入被拒并给出原因"); }
            else { fail++; Log.e(TAG, "FAIL 只读扇区未拦截：" + wj3); }

            // ---------- 7. 真实文件持久化（filesDir/virtual_card.dump） ----------
            try {
                VirtualCardIo store = VirtualCardIo.open(ctx);
                store.reset(ctx);
                NfcWriter.Spec sp = new NfcWriter.Spec();
                sp.k8 = k8;
                sp.k9 = k9;
                sp.w2Fen = 777;
                sp.w1Fen = 4321;
                boolean w = new JSONObject(new NfcWriter().apply(store, sp)).optBoolean("ok", false);
                store.close();
                VirtualCardIo again = VirtualCardIo.open(ctx);
                byte[] d = again.getDump();
                boolean persisted = w
                        && Water.parseWater2Fen(slice(d, 16)) == 777
                        && Water.parseWater1Fen(slice(d, 37)) == 4321;
                if (persisted) { pass++; Log.i(TAG, "ok   虚拟卡落盘/重开一致（777 / 4321 分）"); }
                else { fail++; Log.e(TAG, "FAIL 落盘校验失败 w=" + w); }
            } catch (Throwable t) {
                fail++;
                Log.e(TAG, "FAIL 落盘用例异常 " + t);
            }
            // ---------- 8. 免密钥扇区（S2/S3 消费钱包）写入 ----------
            VirtualCardIo io4 = VirtualCardIo.fromBytes(demo);
            NfcWriter.Spec ps = new NfcWriter.Spec();
            ps.verify = true;
            ps.patch.put(Integer.valueOf(8), Keys.toHex(slice(demo, 8)));
            ps.patch.put(Integer.valueOf(9), Keys.toHex(slice(demo, 9)));
            ps.patch.put(Integer.valueOf(10), Keys.toHex(slice(demo, 10)));
            String pj = new NfcWriter().apply(io4, ps);
            JSONObject pjs = new JSONObject(pj);
            boolean patchOk = pjs.optBoolean("ok", false) && pjs.has("patch")
                    && pjs.getJSONArray("patch").length() == 3;
            if (patchOk) {
                pass++;
                Log.i(TAG, "ok   S2 三个数据块免密钥写入成功（KeyA 由 UID 推导）");
            } else {
                fail++;
                Log.e(TAG, "FAIL S2 免密钥写入失败：" + pj);
            }

            // ---------- 9. 保护：不写 B0 / 不写尾块 ----------
            VirtualCardIo io5 = VirtualCardIo.fromBytes(demo);
            NfcWriter.Spec bad = new NfcWriter.Spec();
            bad.patch.put(Integer.valueOf(0), Keys.toHex(slice(demo, 0)));
            bad.patch.put(Integer.valueOf(11), Keys.toHex(slice(demo, 11)));
            String bj = new NfcWriter().apply(io5, bad);
            boolean refused = !new JSONObject(bj).optBoolean("ok", true)
                    && bj.contains("不写厂商块 B0")
                    && bj.contains("默认不写尾块");
            if (refused) {
                pass++;
                Log.i(TAG, "ok   B0 / 尾块写入被拒（需显式 allowTrailer）");
            } else {
                fail++;
                Log.e(TAG, "FAIL B0/尾块保护未生效：" + bj);
            }
        } catch (Throwable t) {
            fail++;
            Log.e(TAG, "FAIL 自检异常 " + t);
        }

        String verdict = fail == 0 ? "SELFTEST PASS" : "SELFTEST FAIL";
        String line = verdict + " pass=" + pass + " fail=" + fail;
        report.append(line);
        if (fail == 0) Log.i(TAG, line);
        else Log.e(TAG, line);
        return report.toString();
    }

    private static byte[] slice(byte[] dump, int block) {
        byte[] out = new byte[16];
        System.arraycopy(dump, block * 16, out, 0, 16);
        return out;
    }
}
