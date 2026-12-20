import android.content.Context;
import android.content.res.AssetManager;

import top.tyyz2415.cardreader.Keys;
import top.tyyz2415.cardreader.VirtualCardIo;
import top.tyyz2415.cardreader.Water;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/**
 * 虚拟卡（VirtualCardIo）纯 JVM 测试：认证语义、读写、只读扇区、落盘持久化。
 * 不依赖 Android 运行时（Context / AssetManager / Log 用 tests/stubs 里的桩）。
 */
public class VCardTest {

    private static int pass = 0;
    private static int fail = 0;

    public static void main(String[] args) throws Exception {
        String demoPath = args.length > 0 ? args[0] : "tests/fixtures/demo.dump";
        byte[] demo = Files.readAllBytes(Paths.get(demoPath));

        // 假 Context：assets/demo.dump + 临时 filesDir
        Path tmp = Files.createTempDirectory("tyyz-vcard");
        FakeContext ctx = new FakeContext(tmp.toFile(), demo);

        // ---------- 播种 ----------
        VirtualCardIo io = VirtualCardIo.open(ctx);
        check("open() 用 assets/demo.dump 播种", Keys.toHex(io.uid()).equals("3779F969"), Keys.toHex(io.uid()));
        check("播种后 1024 字节 getDump", io.getDump().length == 1024, "");
        File storeFile = new File(tmp.toFile(), VirtualCardIo.FILE_NAME);
        check("播种后落盘文件存在且 1024 字节", storeFile.exists() && storeFile.length() == 1024, "len=" + (storeFile.exists() ? storeFile.length() : -1));

        // ---------- 认证 ----------
        byte[] uid = io.uid();
        byte[] k4a = Keys.deriveS4A(uid);
        check("S4 用推导 KeyA 认证成功", io.auth(4, k4a, null), "");
        check("认证后 authMode=KeyA", "KeyA".equals(io.authMode()), String.valueOf(io.authMode()));
        check("S4 错误密钥认证失败", !io.auth(4, new byte[]{1, 2, 3, 4, 5, 6}, null), "");
        check("S9 用尾块 KeyA 认证成功", io.auth(9, Keys.hexToBytes("B4F310555FBD", 6), null), "");
        check("空白扇区 S12 接受 FF..FF", io.auth(12, Keys.DEFAULT_KEY.clone(), null), "");

        // ---------- 读 ----------
        byte[] b16 = io.readBlock(16);
        check("B16 余额 1500 分", Water.parseWater2Fen(b16) == 1500, String.valueOf(Water.parseWater2Fen(b16)));
        check("B37 余额 1500 分", Water.parseWater1Fen(io.readBlock(37)) == 1500, "");

        // ---------- 未认证扇区读失败 ----------
        VirtualCardIo io2 = VirtualCardIo.fromBytes(demo);
        boolean threw = false;
        try {
            io2.readBlock(16);
        } catch (Exception e) {
            threw = true;
        }
        check("未认证读 S4 数据块抛异常", threw, "");
        check("Sector 0 免认证可读", io2.readBlock(0).length == 16, "");

        // ---------- 写 + 落盘 ----------
        io.auth(4, k4a, null);
        byte[] nb = Water.water2Block(600, -1, -1, b16);
        io.writeBlock(16, nb);
        io.writeBlock(18, nb);
        check("写后内存 B16 余额 600 分", Water.parseWater2Fen(io.readBlock(16)) == 600, "");
        check("写后 B16 校验自洽", Water.water2SelfCheck(io.readBlock(16)), "");
        VirtualCardIo reopened = VirtualCardIo.open(ctx);
        reopened.auth(4, k4a, null);
        check("重新 open 读到落盘后的 600 分", Water.parseWater2Fen(reopened.readBlock(16)) == 600,
                String.valueOf(Water.parseWater2Fen(reopened.readBlock(16))));

        // ---------- 只读扇区 ----------
        VirtualCardIo io3 = VirtualCardIo.fromBytes(demo);
        io3.auth(9, Keys.hexToBytes("B4F310555FBD", 6), null);
        io3.setReadOnlySector(9);
        boolean blocked = false;
        try {
            io3.writeBlock(37, Water.water1Block(1000));
        } catch (Exception e) {
            blocked = String.valueOf(e.getMessage()).contains("只允许读");
        }
        check("只读扇区写入被拒并提示", blocked, "");
        io3.clearReadOnlySector(9);
        io3.writeBlock(37, Water.water1Block(1000));
        check("解除只读后可写", Water.parseWater1Fen(io3.readBlock(37)) == 1000, "");

        // ---------- 尾块限制 ----------
        VirtualCardIo io4 = VirtualCardIo.fromBytes(demo);
        io4.auth(1, null, Keys.deriveS123(demo));
        boolean trailerBlocked = false;
        try {
            io4.writeBlock(3, new byte[16]);
        } catch (Exception e) {
            trailerBlocked = true;
        }
        check("KeyB 认证下写尾块被拒（KeyA 专写）", trailerBlocked, "");

        // ---------- 整卡替换 ----------
        byte[] other = demo.clone();
        for (int i = 0; i < 4; i++) other[i] = (byte) (i + 1);
        io4.setDump(other);
        check("setDump 覆盖 UID", Keys.toHex(io4.uid()).equals("01020304"), Keys.toHex(io4.uid()));
        check("错误长度 setDump 抛异常", throwsOnBadLength(io4), "");

        System.out.println("PASS " + pass + " / FAIL " + fail);
        if (fail > 0) System.exit(1);
    }

    private static boolean throwsOnBadLength(VirtualCardIo io) {
        try {
            io.setDump(new byte[10]);
            return false;
        } catch (IllegalArgumentException e) {
            return true;
        }
    }

    private static void check(String name, boolean cond, String detail) {
        if (cond) {
            pass++;
            System.out.println("  ok   " + name);
        } else {
            fail++;
            System.out.println("  FAIL " + name + "  -> " + detail);
        }
    }

    /** 假 Context：assets 里给 demo.dump，filesDir 指向临时目录。 */
    static class FakeContext extends Context {
        private final File dir;
        private final byte[] demo;

        FakeContext(File dir, byte[] demo) {
            this.dir = dir;
            this.demo = demo;
        }

        @Override
        public File getFilesDir() {
            return dir;
        }

        @Override
        public AssetManager getAssets() {
            return new AssetManager() {
                @Override
                public InputStream open(String name) throws IOException {
                    if (!"demo.dump".equals(name)) throw new IOException("no asset " + name);
                    return new ByteArrayInputStream(demo);
                }
            };
        }
    }
}
