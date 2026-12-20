package top.tyyz2415.cardreader;

import android.nfc.Tag;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 读卡器（传输无关）：真机 NFC 与虚拟卡共用。
 *
 * 读块策略与原 Kotlin 版逐行等价：
 *  - Block 0：先直接读，失败再用默认密钥 FF..FF 认证后重试
 *  - Sector 1-3：UID 推导密钥（KeyA，KeyB 同值）
 *  - Sector 4：UID 推导密钥（KeyA），失败再试固定 KeyB
 *  - Sector 8/9：调用方传入的 KeyA，失败再试 KeyA^T2
 * 返回结构不变：{uid, blocks:{块号:hex}, errors:[], readCount}
 */
public class NfcReader {

    /** 真机入口（保留原调用方式）。 */
    public String read(Tag tag, byte[] k8, byte[] k9) {
        MifareClassicIo io = MifareClassicIo.open(tag);
        if (io == null) {
            return errorJson("不是 MIFARE Classic 卡，或手机 NFC 芯片不支持 M1");
        }
        try {
            return read(io, k8, k9);
        } finally {
            io.close();
        }
    }

    /** 传输无关入口：真机 / 虚拟卡共用。 */
    public String read(CardIo io, byte[] k8, byte[] k9) {
        JSONObject result = new JSONObject();
        JSONObject blocks = new JSONObject();
        JSONArray errors = new JSONArray();
        try {
            byte[] uid = io.uid();
            if (uid == null || uid.length < 4) {
                return errorJson("读取 UID 失败");
            }

            byte[] k123 = Keys.deriveS123(uid);
            byte[] k4 = Keys.deriveS4A(uid);

            if (!readBlock(io, 0, blocks, errors)) {
                if (io.auth(0, Keys.DEFAULT_KEY, Keys.DEFAULT_KEY)) {
                    readBlock(io, 0, blocks, errors);
                }
            }

            for (int s = 1; s <= 3; s++) {
                if (io.auth(s, k123, k123)) {
                    readDataBlocks(io, s, blocks, errors);
                } else {
                    errors.put("S" + s + " 认证失败（KeyA/KeyB）");
                }
            }

            if (io.auth(4, k4, Keys.S4B)) {
                readDataBlocks(io, 4, blocks, errors);
            } else {
                errors.put("S4 认证失败（KeyA/KeyB）");
            }

            int[] sectors = {8, 9};
            byte[][] keys = {k8, k9};
            for (int i = 0; i < sectors.length; i++) {
                int sector = sectors[i];
                byte[] key = keys[i];
                if (key == null || key.length != 6) {
                    errors.put("S" + sector + " 未提供密钥，跳过");
                    continue;
                }
                byte[] keyB = null;
                try {
                    keyB = Keys.xor6(key, Keys.T2);
                } catch (Exception ignored) {
                }
                if (io.auth(sector, key, keyB)) {
                    readDataBlocks(io, sector, blocks, errors);
                } else {
                    errors.put("S" + sector + " 认证失败（KeyA/KeyB）");
                }
            }

            result.put("uid", Keys.toHex(uid));
            result.put("blocks", blocks);
            result.put("errors", errors);
            result.put("readCount", blocks.length());
            result.put("source", io.kind());
            return result.toString();
        } catch (Exception e) {
            return errorJson("读卡异常：" + message(e));
        }
    }

    static String message(Exception e) {
        String m = e.getMessage();
        return m == null ? e.toString() : m;
    }

    private void readDataBlocks(CardIo io, int sector, JSONObject blocks, JSONArray errors) {
        for (int i = 0; i <= 2; i++) {
            readBlock(io, sector * 4 + i, blocks, errors);
        }
    }

    private boolean readBlock(CardIo io, int block, JSONObject blocks, JSONArray errors) {
        try {
            byte[] data = io.readBlock(block);
            if (data != null && data.length == 16) {
                blocks.put(String.valueOf(block), Keys.toHex(data));
                return true;
            }
            errors.put("块 " + block + " 数据长度异常");
            return false;
        } catch (Exception e) {
            errors.put("块 " + block + " 读取失败");
            return false;
        }
    }

    static String errorJson(String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("error", message);
        } catch (Exception ignored) {
        }
        return obj.toString();
    }
}
