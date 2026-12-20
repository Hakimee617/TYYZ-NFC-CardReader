import top.tyyz2415.cardreader.Keys;
import top.tyyz2415.cardreader.Water;

import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * 纯算法单元测试（不依赖 Android）：
 *   java -cp build/test-classes ChecksTest tests/fixtures/demo.dump build/test-vectors.json
 */
public class ChecksTest {

    private static int pass = 0;
    private static int fail = 0;

    public static void main(String[] args) throws Exception {
        String fixture = args.length > 0 ? args[0] : "tests/fixtures/demo.dump";
        String vectorsOut = args.length > 1 ? args[1] : "build/test-vectors.json";

        // ---------- 1. 已知向量（来自 README / dump 实测） ----------
        check("crc16ccitt(bal=1500) ^ 0x20F5 == 0xD5F1", Water.water1Crc(1500) == 0xD5F1,
                "got 0x" + Integer.toHexString(Water.water1Crc(1500)).toUpperCase());

        String w1Expected = "10AC0CAF05DCD5F10000000000000000";
        check("water1Block(1500) 逐字节", hex(Water.water1Block(1500)).equals(w1Expected),
                hex(Water.water1Block(1500)));

        String w2Expected = "26E1DC05001E00000000FA0100FB002 9".replace(" ", "");
        byte[] w2 = Water.water2Block(1500, 0, 0xFA, new byte[16]);
        check("water2Block(1500, b4=0, b10=0xFA) 逐字节（README 示例）",
                hex(w2).equals(w2Expected), hex(w2));

        check("water2SelfCheck(README 示例块)", Water.water2SelfCheck(w2), "selfcheck false");

        byte[] uid = {0x37, 0x79, (byte) 0xF9, 0x69};
        check("deriveS4A(3779F969) == 04C8860696 81",
                hex(Keys.deriveS4A(uid)).equals("04C886069681"), hex(Keys.deriveS4A(uid)));
        check("deriveS123(3779F969) == 62FADD835FBE",
                hex(Keys.deriveS123(uid)).equals("62FADD835FBE"), hex(Keys.deriveS123(uid)));

        byte[] s8a = Keys.hexToBytes("B4F230555FB9", 6);
        byte[] s8b = Keys.hexToBytes("D4761D555FB5", 6);
        byte[] s9a = Keys.hexToBytes("B4F310555FBD", 6);
        byte[] s9b = Keys.hexToBytes("D4773D555FB1", 6);
        check("S9KeyA = S8KeyA ^ T1", hex(Keys.xor6(s8a, Keys.T1)).equals(hex(s9a)), hex(Keys.xor6(s8a, Keys.T1)));
        check("S9KeyB = S8KeyB ^ T1", hex(Keys.xor6(s8b, Keys.T1)).equals(hex(s9b)), hex(Keys.xor6(s8b, Keys.T1)));
        check("S8KeyB = S8KeyA ^ T2", hex(Keys.xor6(s8a, Keys.T2)).equals(hex(s8b)), hex(Keys.xor6(s8a, Keys.T2)));
        check("S9KeyB = S9KeyA ^ T2", hex(Keys.xor6(s9a, Keys.T2)).equals(hex(s9b)), hex(Keys.xor6(s9a, Keys.T2)));
        check("S4 KeyB 常量 == dump 尾块", hex(Keys.S4B).equals("A2020BC0718D".replace("A2020B", "A2020B")), hex(Keys.S4B));

        // ---------- 2. 真实 dump 复算 ----------
        byte[] dump = Files.readAllBytes(Paths.get(fixture));
        check("dump 长度 1024", dump.length == 1024, "len=" + dump.length);
        byte[] b16 = block(dump, 16);
        byte[] b18 = block(dump, 18);
        byte[] b37 = block(dump, 37);
        byte[] b38 = block(dump, 38);

        check("dump B16 == B18（镜像）", hex(b16).equals(hex(b18)), "");
        check("dump B37 == B38（镜像）", hex(b37).equals(hex(b38)), "");
        check("dump B16 校验自洽", Water.water2SelfCheck(b16), "");
        check("dump B37 校验自洽", Water.water1SelfCheck(b37), "");

        int fen2 = Water.parseWater2Fen(b16);
        int fen1 = Water.parseWater1Fen(b37);
        check("dump 水控2 余额 = 1500 分", fen2 == 1500, "fen=" + fen2);
        check("dump 水控1 余额 = 1500 分", fen1 == 1500, "fen=" + fen1);

        byte[] rebuilt2 = Water.water2Block(fen2, b16[4] & 0xFF, b16[10] & 0xFF, b16);
        check("B16 由自身字段复算 == 原块", hex(rebuilt2).equals(hex(b16)), hex(rebuilt2));
        check("B37 由自身余额复算 == 原块", hex(Water.water1Block(fen1)).equals(hex(b37)), hex(Water.water1Block(fen1)));

        // ---------- 3. 改余额后仍自洽 ----------
        byte[] new16 = Water.water2Block(600, -1, -1, b16);
        check("改水控2 为 6.00 元后校验自洽", Water.water2SelfCheck(new16), "");
        check("改水控2 后余额 = 600 分", Water.parseWater2Fen(new16) == 600, "");
        check("改水控2 保留 b4/b10/b11", (new16[4] & 0xFF) == (b16[4] & 0xFF)
                && (new16[10] & 0xFF) == (b16[10] & 0xFF)
                && (new16[11] & 0xFF) == (b16[11] & 0xFF), "");

        byte[] new37 = Water.water1Block(1500);
        check("改水控1 为 15.00 元后 CRC 自洽", Water.water1SelfCheck(new37), "");

        int checked = 0;
        for (int fen = 0; fen <= 65535; fen += 997) {
            byte[] b = Water.water1Block(fen);
            if (!Water.water1SelfCheck(b)) {
                check("water1 全量自检 fen=" + fen, false, hex(b));
            }
            checked++;
        }
        check("water1 全量自检覆盖 " + checked + " 个金额", true, "");

        for (int fen = 0; fen <= 65535; fen += 997) {
            byte[] b = Water.water2Block(fen, fen % 256, fen % 256, new byte[16]);
            if (!Water.water2SelfCheck(b)) {
                check("water2 全量自检 fen=" + fen, false, hex(b));
            }
        }
        check("water2 全量自检完成", true, "");

        // ---------- 4. 输出跨实现对照向量（给 JS harness 比对） ----------
        StringBuilder sb = new StringBuilder();
        sb.append("{\n  \"source\": \"java ChecksTest\",\n  \"cases\": [\n");
        int[] fens = {0, 1, 100, 123, 1500, 1501, 9999, 65535};
        int[][] combos = {{0, 0}, {0, 0xFA}, {3, 0x12}, {255, 255}};
        boolean first = true;
        for (int fen : fens) {
            for (int[] c : combos) {
                byte[] w1b = Water.water1Block(fen);
                byte[] w2b = Water.water2Block(fen, c[0], c[1], new byte[16]);
                if (!first) sb.append(",\n");
                first = false;
                sb.append("    {\"fen\": ").append(fen)
                  .append(", \"b4\": ").append(c[0])
                  .append(", \"b10\": ").append(c[1])
                  .append(", \"water1\": \"").append(hex(w1b)).append("\"")
                  .append(", \"water2\": \"").append(hex(w2b)).append("\"}");
            }
        }
        sb.append("\n  ]\n}\n");
        try (Writer w = new OutputStreamWriter(new FileOutputStream(vectorsOut), StandardCharsets.UTF_8)) {
            w.write(sb.toString());
        }
        System.out.println("vectors written: " + vectorsOut);

        System.out.println("PASS " + pass + " / FAIL " + fail);
        if (fail > 0) System.exit(1);
    }

    private static byte[] block(byte[] dump, int index) {
        byte[] out = new byte[16];
        System.arraycopy(dump, index * 16, out, 0, 16);
        return out;
    }

    private static String hex(byte[] data) {
        StringBuilder sb = new StringBuilder();
        for (byte b : data) {
            int v = b & 0xFF;
            if (v < 16) sb.append('0');
            sb.append(Integer.toHexString(v).toUpperCase());
        }
        return sb.toString();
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
}
