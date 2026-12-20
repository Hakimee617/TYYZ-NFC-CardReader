package top.tyyz2415.cardreader;

import android.content.Context;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * 虚拟卡：把一张 1024 字节的 MIFARE Classic dump 当作「卡」，
 * 在没有 NFC 的环境（MuMu 模拟器、桌面）里跑通同一条 读 / 改余额 / 写 / 回读 通路。
 *
 * - 认证：比对尾块里的 KeyA / KeyB（空白扇区接受 FF..FF）
 * - 写入：改动内存字节后立即原子落盘（filesDir/virtual_card.dump）
 * - 可选：标记某扇区只读，用于回归「访问位锁定」错误路径
 */
public class VirtualCardIo implements CardIo {

    public static final int SIZE = 1024;
    public static final String FILE_NAME = "virtual_card.dump";
    private static final String DEMO_ASSET = "demo.dump";
    private static final String TAG = "TYYZ_VCARD";

    private final byte[] data;
    private final File store;
    private final Set<Integer> authed = new HashSet<Integer>();
    private final Set<Integer> readOnly = new HashSet<Integer>();
    private String authMode;

    private VirtualCardIo(byte[] data, File store) {
        this.data = data;
        this.store = store;
    }

    /** 不落盘的虚拟卡（自检用）。 */
    public static VirtualCardIo fromBytes(byte[] dump) {
        byte[] d = new byte[SIZE];
        if (dump != null) System.arraycopy(dump, 0, d, 0, Math.min(dump.length, SIZE));
        return new VirtualCardIo(d, null);
    }

    /** 打开持久化虚拟卡：优先读 filesDir，缺失或损坏则用 assets/demo.dump 播种。 */
    public static VirtualCardIo open(Context ctx) {
        File f = new File(ctx.getFilesDir(), FILE_NAME);
        byte[] d = readFile(f);
        if (d == null) {
            d = readAsset(ctx, DEMO_ASSET);
            if (d == null) {
                Log.w(TAG, "缺 assets/" + DEMO_ASSET + "，使用空白卡");
                d = blankDemo();
            }
            writeFile(f, d);
            Log.i(TAG, "虚拟卡已用 " + DEMO_ASSET + " 播种");
        }
        return new VirtualCardIo(d, f);
    }

    public static byte[] readAsset(Context ctx, String name) {
        try {
            InputStream in = ctx.getAssets().open(name);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            in.close();
            byte[] out = bos.toByteArray();
            if (out.length != SIZE) {
                Log.w(TAG, "assets/" + name + " 长度 " + out.length + " != 1024");
                return null;
            }
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    private static byte[] readFile(File f) {
        if (f == null || !f.exists() || f.length() != SIZE) return null;
        try {
            RandomAccessFile raf = new RandomAccessFile(f, "r");
            byte[] d = new byte[SIZE];
            raf.readFully(d);
            raf.close();
            return d;
        } catch (Exception e) {
            return null;
        }
    }

    private static void writeFile(File f, byte[] d) {
        if (f == null) return;
        File tmp = new File(f.getParentFile(), f.getName() + ".tmp");
        try {
            FileOutputStream out = new FileOutputStream(tmp);
            out.write(d, 0, SIZE);
            out.getFD().sync();
            out.close();
            if (f.exists() && !f.delete()) Log.w(TAG, "旧虚拟卡删除失败");
            if (!tmp.renameTo(f)) Log.w(TAG, "虚拟卡落盘失败（rename）");
        } catch (Exception e) {
            Log.w(TAG, "虚拟卡落盘异常：" + e);
        }
    }

    private void persist() {
        if (store != null) writeFile(store, data);
    }

    /** 整卡替换（导入 dump），并落盘。 */
    public void setDump(byte[] dump) {
        if (dump == null || dump.length != SIZE) throw new IllegalArgumentException("需要 1024 字节");
        System.arraycopy(dump, 0, data, 0, SIZE);
        authed.clear();
        persist();
    }

    /** 当前整卡字节（副本）。 */
    public byte[] getDump() {
        byte[] out = new byte[SIZE];
        System.arraycopy(data, 0, out, 0, SIZE);
        return out;
    }

    /** 重置为 assets/demo.dump（ctx 为空则用空白卡）。 */
    public void reset(Context ctx) {
        byte[] d = ctx == null ? null : readAsset(ctx, DEMO_ASSET);
        if (d == null) d = blankDemo();
        System.arraycopy(d, 0, data, 0, SIZE);
        authed.clear();
        persist();
    }

    private static byte[] blankDemo() {
        byte[] d = new byte[SIZE];
        for (int s = 0; s < 16; s++) {
            int off = s * 64 + 48;
            for (int i = 0; i < 6; i++) {
                d[off + i] = (byte) 0xFF;
                d[off + 10 + i] = (byte) 0xFF;
            }
            d[off + 6] = (byte) 0xFF;
            d[off + 7] = 0x07;
            d[off + 8] = (byte) 0x80;
            d[off + 9] = 0x69;
        }
        return d;
    }

    /** 扇区尾块里已知的 KeyA（全 0 / 全 FF 返回 null）。 */
    public byte[] trailerKeyA(int sector) {
        int off = sector * 64 + 48;
        byte[] k = Arrays.copyOfRange(data, off, off + 6);
        return isBlankKey(k) ? null : k;
    }

    public byte[] trailerKeyB(int sector) {
        int off = sector * 64 + 58;
        byte[] k = Arrays.copyOfRange(data, off, off + 6);
        return isBlankKey(k) ? null : k;
    }

    public void setReadOnlySector(int sector) {
        readOnly.add(Integer.valueOf(sector));
    }

    public void clearReadOnlySector(int sector) {
        readOnly.remove(Integer.valueOf(sector));
    }

    @Override
    public String kind() {
        return "virtual";
    }

    @Override
    public byte[] uid() {
        return Arrays.copyOfRange(data, 0, 4);
    }

    @Override
    public String authMode() {
        return authMode;
    }

    @Override
    public boolean auth(int sector, byte[] keyA, byte[] keyB) {
        if (sector < 0 || sector > 15) return false;
        int off = sector * 64 + 48;
        byte[] tA = Arrays.copyOfRange(data, off, off + 6);
        byte[] tB = Arrays.copyOfRange(data, off + 10, off + 16);

        if (matches(keyA, tA)) {
            authMode = "KeyA";
            authed.add(Integer.valueOf(sector));
            return true;
        }
        if (matches(keyB, tB)) {
            authMode = "KeyB";
            authed.add(Integer.valueOf(sector));
            return true;
        }
        return false;
    }

    private static boolean matches(byte[] given, byte[] stored) {
        if (given == null || given.length != 6) return false;
        if (Arrays.equals(given, stored)) return true;
        // 空白扇区：尾块全 0 / 全 FF，视为只有出厂密钥
        return isBlankKey(stored) && isAllFF(given);
    }

    private static boolean isBlankKey(byte[] k) {
        boolean zero = true, ff = true;
        for (byte b : k) {
            if (b != 0) zero = false;
            if ((b & 0xFF) != 0xFF) ff = false;
        }
        return zero || ff;
    }

    private static boolean isAllFF(byte[] k) {
        for (byte b : k) {
            if ((b & 0xFF) != 0xFF) return false;
        }
        return true;
    }

    @Override
    public byte[] readBlock(int block) throws Exception {
        if (block < 0 || block > 63) throw new Exception("块号越界：" + block);
        int sector = block / 4;
        // 真卡上 Sector 0 数据块通常免认证可读，其它扇区必须先认证
        if (sector != 0 && !authed.contains(Integer.valueOf(sector))) {
            throw new Exception("扇区 " + sector + " 未认证");
        }
        return Arrays.copyOfRange(data, block * 16, block * 16 + 16);
    }

    @Override
    public void writeBlock(int block, byte[] d) throws Exception {
        if (block < 0 || block > 63) throw new Exception("块号越界：" + block);
        if (d == null || d.length != 16) throw new Exception("写入需要 16 字节");
        int sector = block / 4;
        if (!authed.contains(Integer.valueOf(sector))) throw new Exception("扇区 " + sector + " 未认证，拒绝写入");
        if (readOnly.contains(Integer.valueOf(sector))) {
            throw new Exception("扇区 " + sector + " 访问位只允许读（模拟锁定）");
        }
        if (block % 4 == 3 && !"KeyA".equals(authMode)) {
            throw new Exception("尾块只能用 KeyA 写");
        }
        System.arraycopy(d, 0, data, block * 16, 16);
        persist();
    }

    @Override
    public void close() {
        persist();
    }
}
