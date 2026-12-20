package android.util;

/** JVM 测试用 Log 桩（只为了让 VirtualCardIo 能在桌面 JVM 上跑）。 */
public final class Log {
    private Log() {
    }

    public static int i(String tag, String msg) {
        return 0;
    }

    public static int w(String tag, String msg) {
        return 0;
    }

    public static int e(String tag, String msg) {
        return 0;
    }
}
