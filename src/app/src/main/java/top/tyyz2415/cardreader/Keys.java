package top.tyyz2415.cardreader;

/** 密钥推导与十六进制工具（与 web/js/core.js 中的实现保持一致）。 */
public final class Keys {

    /** MIFARE 出厂默认密钥 FF FF FF FF FF FF。 */
    public static final byte[] DEFAULT_KEY = {
            (byte) 0xFF, (byte) 0xFF, (byte) 0xFF, (byte) 0xFF, (byte) 0xFF, (byte) 0xFF
    };

    /** S9 KeyA = S8 KeyA ^ T1；S9 KeyB = S8 KeyB ^ T1。 */
    public static final byte[] T1 = {0x00, 0x01, 0x20, 0x00, 0x00, 0x04};

    /** KeyB = KeyA ^ T2（S8 / S9 均成立）。 */
    public static final byte[] T2 = {0x60, (byte) 0x84, 0x2D, 0x00, 0x00, 0x0C};

    /** Sector 4 KeyB 为全卡固定常量。 */
    public static final byte[] S4B = {(byte) 0xA2, 0x02, 0x0B, (byte) 0xC0, 0x71, (byte) 0x8D};

    private Keys() {
    }

    /** Sector 1-3 KeyA（= KeyB）= f(UID)。 */
    public static byte[] deriveS123(byte[] uid) {
        requireUid(uid);
        int u0 = uid[0] & 0xFF;
        int u1 = uid[1] & 0xFF;
        int u2 = uid[2] & 0xFF;
        int u3 = uid[3] & 0xFF;
        return new byte[]{
                (byte) (u1 ^ 0x1B),
                (byte) (u3 ^ 0x93),
                (byte) (u2 ^ 0x24),
                (byte) (u3 ^ 0xEA),
                (byte) (u1 ^ 0x26),
                (byte) (u0 ^ 0x89)
        };
    }

    /** Sector 4 KeyA = 04 || ~UID[0..3] || 81。 */
    public static byte[] deriveS4A(byte[] uid) {
        requireUid(uid);
        return new byte[]{
                0x04,
                (byte) (uid[0] ^ 0xFF),
                (byte) (uid[1] ^ 0xFF),
                (byte) (uid[2] ^ 0xFF),
                (byte) (uid[3] ^ 0xFF),
                (byte) 0x81
        };
    }

    public static byte[] xor6(byte[] a, byte[] b) {
        if (a == null || b == null || a.length != 6 || b.length != 6) {
            throw new IllegalArgumentException("异或需要两把 6 字节密钥");
        }
        byte[] out = new byte[6];
        for (int i = 0; i < 6; i++) {
            out[i] = (byte) (a[i] ^ b[i]);
        }
        return out;
    }

    public static String toHex(byte[] data) {
        StringBuilder sb = new StringBuilder(data.length * 2);
        for (byte b : data) {
            int v = b & 0xFF;
            if (v < 0x10) sb.append('0');
            sb.append(Integer.toHexString(v).toUpperCase());
        }
        return sb.toString();
    }

    /** 解析必须恰好 len 字节的十六进制串；非法返回 null。 */
    public static byte[] hexToBytes(String hex, int len) {
        if (hex == null) return null;
        String clean = hex.replaceAll("[^0-9a-fA-F]", "");
        if (clean.length() != len * 2) return null;
        try {
            byte[] out = new byte[len];
            for (int i = 0; i < len; i++) {
                out[i] = (byte) Integer.parseInt(clean.substring(i * 2, i * 2 + 2), 16);
            }
            return out;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static void requireUid(byte[] uid) {
        if (uid == null || uid.length < 4) {
            throw new IllegalArgumentException("UID 至少 4 字节");
        }
    }
}
