package top.tyyz2415.cardreader;

/**
 * 卡片访问抽象：把「手机 NFC 真卡」和「虚拟卡（文件）」统一成同一套读/认证/写接口，
 * 让 NfcReader / NfcWriter 只有一份实现，两种来源共用同一条业务通路。
 */
public interface CardIo {

    /** 来源标识：nfc = 真机 NFC，virtual = 虚拟卡。 */
    String kind();

    /** 卡片 UID（4 字节）。 */
    byte[] uid();

    /** 上一次 auth() 成功的密钥类型：KeyA / KeyB / null。 */
    String authMode();

    /** 用 KeyA 或 KeyB 认证扇区，任一成功即返回 true。 */
    boolean auth(int sector, byte[] keyA, byte[] keyB);

    /** 读一个块（16 字节）。 */
    byte[] readBlock(int block) throws Exception;

    /** 写一个块（16 字节）。 */
    void writeBlock(int block, byte[] data) throws Exception;

    /** 释放资源。 */
    void close();
}
