package top.tyyz2415.cardreader;

/**
 * 水控 1 / 水控 2 的纯算法（与 web/js/editor.js 中 edWater1 / edWater2 完全一致）。
 * 不依赖 Android 类，便于在桌面 JVM 上做单元测试。
 */
public final class Water {

    /** 水控 1 余额块固定前缀。 */
    public static final byte[] W1_MAGIC = {0x10, (byte) 0xAC, 0x0C, (byte) 0xAF};

    /** 校验异或常量。 */
    public static final int W1_CRC_XOR = 0x20F5;

    /** 数据格式上限 65535 分 = 655.35 元。 */
    public static final int MAX_FEN = 65535;

    /** 水控 1 水机物理识别上限 1500 分 = 15.00 元。 */
    public static final int W1_DEVICE_MAX_FEN = 1500;

    private Water() {
    }

    /** CRC-16-CCITT：poly 0x1021，init 0x0000。 */
    public static int crc16ccitt(byte[] data) {
        int crc = 0;
        int poly = 0x1021;
        for (byte b : data) {
            crc ^= ((b & 0xFF) << 8);
            for (int i = 0; i < 8; i++) {
                if ((crc & 0x8000) != 0) {
                    crc = ((crc << 1) ^ poly) & 0xFFFF;
                } else {
                    crc = (crc << 1) & 0xFFFF;
                }
            }
        }
        return crc & 0xFFFF;
    }

    /** 余额（分）→ 水控 1 CRC 校验值。 */
    public static int water1Crc(int fen) {
        int clamped = clampFen(fen);
        byte[] bal = {(byte) ((clamped >> 8) & 0xFF), (byte) (clamped & 0xFF)};
        return (crc16ccitt(bal) ^ W1_CRC_XOR) & 0xFFFF;
    }

    /** 余额（分）→ 水控 1 的 16 字节余额块（B37，B38 与它逐字节相同）。 */
    public static byte[] water1Block(int fen) {
        int clamped = clampFen(fen);
        int crc = water1Crc(clamped);
        byte[] out = new byte[16];
        out[0] = W1_MAGIC[0];
        out[1] = W1_MAGIC[1];
        out[2] = W1_MAGIC[2];
        out[3] = W1_MAGIC[3];
        out[4] = (byte) ((clamped >> 8) & 0xFF);
        out[5] = (byte) (clamped & 0xFF);
        out[6] = (byte) ((crc >> 8) & 0xFF);
        out[7] = (byte) (crc & 0xFF);
        return out;
    }

    /** 解析水控 1 余额（分）；前缀不符返回 -1。 */
    public static int parseWater1Fen(byte[] b37) {
        if (b37 == null || b37.length < 8) return -1;
        for (int i = 0; i < 4; i++) {
            if (b37[i] != W1_MAGIC[i]) return -1;
        }
        return ((b37[4] & 0xFF) << 8) | (b37[5] & 0xFF);
    }

    /** 水控 1 块自检：前缀 + CRC + 后 8 字节为 00。 */
    public static boolean water1SelfCheck(byte[] b37) {
        if (b37 == null || b37.length != 16) return false;
        int fen = parseWater1Fen(b37);
        if (fen < 0) return false;
        int crc = ((b37[6] & 0xFF) << 8) | (b37[7] & 0xFF);
        if (crc != water1Crc(fen)) return false;
        for (int i = 8; i < 16; i++) {
            if (b37[i] != 0) return false;
        }
        return true;
    }

    /**
     * 生成水控 2 的 B16 块（B18 与它逐字节相同）。
     *
     * @param fen     余额（分），0..65535
     * @param b4      交易次数；-1 表示沿用 orig[4]
     * @param counter b10 计数；-1 表示沿用 orig[10]
     * @param orig    卡上原 B16（保留 b6..b9 / b12 / b14 等未知字节）；可为 null
     */
    public static byte[] water2Block(int fen, int b4, int counter, byte[] orig) {
        byte[] out = new byte[16];
        if (orig != null && orig.length == 16) {
            System.arraycopy(orig, 0, out, 0, 16);
        }
        int f = clampFen(fen);
        out[2] = (byte) (f & 0xFF);
        out[3] = (byte) ((f >> 8) & 0xFF);
        if (b4 >= 0) out[4] = (byte) (b4 & 0xFF);
        if (counter >= 0) out[10] = (byte) (counter & 0xFF);

        // 与 editor.js 一致：余额 > 0 且原 b11 == 0 时视为已使用卡
        int b11 = out[11] & 0xFF;
        if (f > 0 && b11 == 0) b11 = 1;
        out[11] = (byte) b11;
        out[13] = (byte) ((b11 == 1) ? ((out[10] + 1) & 0xFF) : (out[10] & 0xFF));

        out[1] = (byte) (((out[2] & 0xFF) + (out[3] & 0xFF) + (out[4] & 0xFF)) & 0xFF);
        out[5] = (byte) ((~(out[1] & 0xFF)) & 0xFF);

        int x = 0;
        for (int i = 1; i < 15; i++) x ^= (out[i] & 0xFF);
        out[0] = (byte) (x & 0xFF);

        int sum = 0;
        for (int i = 1; i < 15; i++) sum += (out[i] & 0xFF);
        out[15] = (byte) ((~sum) & 0xFF);
        return out;
    }

    /** 解析水控 2 余额（分）。 */
    public static int parseWater2Fen(byte[] b16) {
        if (b16 == null || b16.length < 4) return -1;
        return (b16[2] & 0xFF) | ((b16[3] & 0xFF) << 8);
    }

    /** 水控 2 块自检：b1 / b5 / b0 / b15 四项校验是否自洽。 */
    public static boolean water2SelfCheck(byte[] b16) {
        if (b16 == null || b16.length != 16) return false;
        int b1 = (b16[1] & 0xFF);
        int expectB1 = (((b16[2] & 0xFF) + (b16[3] & 0xFF) + (b16[4] & 0xFF)) & 0xFF);
        if (b1 != expectB1) return false;
        if ((b16[5] & 0xFF) != ((~b1) & 0xFF)) return false;

        int x = 0;
        for (int i = 1; i < 15; i++) x ^= (b16[i] & 0xFF);
        if ((b16[0] & 0xFF) != (x & 0xFF)) return false;

        int sum = 0;
        for (int i = 1; i < 15; i++) sum += (b16[i] & 0xFF);
        if ((b16[15] & 0xFF) != ((~sum) & 0xFF)) return false;
        return true;
    }

    /** b11 语义：0 = 未使用初始态，1 = 机器写过。 */
    public static int water2UsedFlag(byte[] b16) {
        return b16 == null || b16.length < 12 ? 0 : (b16[11] & 0xFF);
    }

    public static int clampFen(int fen) {
        if (fen < 0) return 0;
        if (fen > MAX_FEN) return MAX_FEN;
        return fen;
    }

    /** 元 → 分（四舍五入），越界自动 clamp。 */
    public static int yuanToFen(String text) {
        if (text == null) return -1;
        String t = text.trim();
        if (t.length() == 0) return -1;
        try {
            double yuan = Double.parseDouble(t);
            if (Double.isNaN(yuan) || Double.isInfinite(yuan)) return -1;
            long fen = Math.round(yuan * 100.0d);
            if (fen < 0) fen = 0;
            if (fen > MAX_FEN) fen = MAX_FEN;
            return (int) fen;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    /** 分 → 金额文本（两位小数）。 */
    public static String fenToYuan(int fen) {
        if (fen < 0) return "—";
        int i = fen / 100;
        int d = fen % 100;
        return String.valueOf(i) + "." + (d < 10 ? "0" + d : String.valueOf(d));
    }
}
