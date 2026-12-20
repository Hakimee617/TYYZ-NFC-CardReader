package top.tyyz2415.cardreader;

import android.nfc.Tag;
import android.nfc.tech.MifareClassic;

/** 真机 NFC 实现：直接包 android.nfc.tech.MifareClassic。 */
public class MifareClassicIo implements CardIo {

    private final MifareClassic mc;
    private String authMode;

    private MifareClassicIo(MifareClassic mc) {
        this.mc = mc;
    }

    /** 打开卡片；不是 M1 卡返回 null。 */
    public static MifareClassicIo open(Tag tag) {
        MifareClassic mc = MifareClassic.get(tag);
        if (mc == null) return null;
        try {
            mc.connect();
        } catch (Exception e) {
            return null;
        }
        return new MifareClassicIo(mc);
    }

    @Override
    public String kind() {
        return "nfc";
    }

    @Override
    public byte[] uid() {
        try {
            return mc.getTag().getId();
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    public String authMode() {
        return authMode;
    }

    @Override
    public boolean auth(int sector, byte[] keyA, byte[] keyB) {
        try {
            if (keyA != null && keyA.length == 6 && mc.authenticateSectorWithKeyA(sector, keyA)) {
                authMode = "KeyA";
                return true;
            }
        } catch (Exception ignored) {
        }
        try {
            if (keyB != null && keyB.length == 6 && mc.authenticateSectorWithKeyB(sector, keyB)) {
                authMode = "KeyB";
                return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    @Override
    public byte[] readBlock(int block) throws Exception {
        byte[] d = mc.readBlock(block);
        if (d == null || d.length != 16) throw new Exception("块 " + block + " 数据长度异常");
        return d;
    }

    @Override
    public void writeBlock(int block, byte[] data) throws Exception {
        mc.writeBlock(block, data);
    }

    @Override
    public void close() {
        try {
            mc.close();
        } catch (Exception ignored) {
        }
    }
}
