package top.tyyz2415.cardreader;

import android.app.Activity;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.os.Bundle;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

/**
 * WebView 壳：加载 assets/index.html（来自仓库 web/），
 * 通过 JS 桥 window.AndroidNfc 暴露读卡 / 写余额能力。
 *
 * 卡片来源有两种：
 *  - nfc      ：真机 NFC，点按钮后等下一次贴卡，贴卡瞬间完成全部操作
 *  - virtual  ：虚拟卡（文件），无 NFC 环境（如 MuMu）直接执行，不需要贴卡
 *
 * 读结果回调 window.onAndroidNfcResult，写结果回调 window.onAndroidNfcWriteResult。
 */
public class MainActivity extends Activity {

    private static final String TAG = "TYYZ_MAIN";

    private WebView webView;
    private NfcAdapter nfcAdapter;

    /** auto / nfc / virtual（JS 可切换）。 */
    private volatile String forcedMode = "auto";
    private volatile byte[] lastK8;
    private volatile byte[] lastK9;
    /** "read" / "write" / null。 */
    private volatile String pendingOp;
    private volatile String pendingWriteSpec;
    /** pending 操作的时间戳，用于过期丢弃（避免很久以后误写）。 */
    private volatile long pendingSince;
    private volatile boolean busy;

    /** reader mode 回调与标志组（onResume 与「按需重新布防」共用）。 */
    private final NfcAdapter.ReaderCallback readerCallback = new NfcAdapter.ReaderCallback() {
        @Override
        public void onTagDiscovered(Tag tag) {
            handleTag(tag);
        }
    };

    private static final int READER_FLAGS = NfcAdapter.FLAG_READER_NFC_A
            | NfcAdapter.FLAG_READER_NFC_B
            | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK
            | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;

    /** 主线程 Handler：重新布防 reader mode 需要一点延迟。 */
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        nfcAdapter = NfcAdapter.getDefaultAdapter(this);

        webView = new WebView(this);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setAllowFileAccess(true);
        webView.getSettings().setDomStorageEnabled(true);
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new Bridge(), "AndroidNfc");
        webView.loadUrl("file:///android_asset/index.html");
        setContentView(webView);

        if (getIntent() != null && getIntent().getBooleanExtra("selftest", false)) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    SelfTest.run(MainActivity.this);
                }
            }).start();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (nfcAdapter != null && "nfc".equals(currentMode())) {
            try {
                nfcAdapter.enableReaderMode(this, readerCallback, READER_FLAGS, null);
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        try {
            if (nfcAdapter != null) nfcAdapter.disableReaderMode(this);
        } catch (Exception ignored) {
        }
    }

    /**
     * 重新布防 reader mode：Android 只在「卡进入感应场」时回调一次，
     * 卡一直贴着时再点按钮不会收到新事件。disable → 短暂等待 → enable 会重新开始寻卡，
     * 这样「卡已经贴在手机上再点按钮」也能立即触发。
     */
    private void rearmReaderMode() {
        if (nfcAdapter == null || !"nfc".equals(currentMode())) return;
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                try {
                    nfcAdapter.disableReaderMode(MainActivity.this);
                } catch (Exception ignored) {
                }
                ui.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            nfcAdapter.enableReaderMode(MainActivity.this, readerCallback, READER_FLAGS, null);
                        } catch (Exception ignored) {
                        }
                    }
                }, 250);
            }
        }, 0);
    }

    private String currentMode() {
        if ("virtual".equals(forcedMode)) return "virtual";
        if (nfcAdapter == null) return "virtual";
        if (!nfcAdapter.isEnabled()) return "virtual";
        return "nfc";
    }

    private String modeReason() {
        if ("virtual".equals(forcedMode)) return "已手动切换到虚拟卡";
        if (nfcAdapter == null) return "本机没有 NFC（或 NFC 服务不可用），自动使用虚拟卡";
        if (!nfcAdapter.isEnabled()) return "NFC 已关闭，暂用虚拟卡；打开系统 NFC 后切回「手机 NFC」即可读写实体卡";
        return "使用手机 NFC 读写实体卡：点按钮后把卡贴到感应区";
    }

    /** 真机贴卡：读或写，取决于按钮下发的 pending 操作。 */
    private void handleTag(final Tag tag) {
        if (busy) return;
        if (pendingOp != null && System.currentTimeMillis() - pendingSince > 10 * 60 * 1000L) {
            pendingOp = null;
            pendingWriteSpec = null;
        }
        final String op = pendingOp;
        final String specJson = pendingWriteSpec;
        final byte[] k8 = lastK8;
        final byte[] k9 = lastK9;
        busy = true;
        pendingOp = null;
        pendingWriteSpec = null;

        new Thread(new Runnable() {
            @Override
            public void run() {
                boolean isWrite = "write".equals(op);
                String json;
                if (isWrite) {
                    NfcWriter.Spec spec = null;
                    try {
                        spec = NfcWriter.Spec.fromJson(specJson);
                    } catch (Exception e) {
                        spec = null;
                    }
                    if (spec == null) {
                        json = errorJson("写卡参数解析失败（startWrite 收到的 JSON 不合法）");
                    } else {
                        try {
                            json = new NfcWriter().apply(tag, spec);
                        } catch (Throwable t) {
                            json = errorJson("写卡失败：" + t);
                        }
                    }
                } else {
                    try {
                        json = new NfcReader().read(tag, k8, k9);
                    } catch (Throwable t) {
                        json = errorJson("读卡失败：" + t);
                    }
                }
                deliver(op != null ? op : "read", json);
            }
        }).start();
    }

    /** 虚拟卡：不贴卡，直接跑同一条通路。 */
    private void runVirtual(final String op, final String specJson, final byte[] k8, final byte[] k9) {
        if (busy) return;
        busy = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                boolean isWrite = "write".equals(op);
                String json;
                VirtualCardIo io = VirtualCardIo.open(MainActivity.this);
                try {
                    if (isWrite) {
                        NfcWriter.Spec spec = NfcWriter.Spec.fromJson(specJson);
                        json = new NfcWriter().apply(io, spec);
                    } else {
                        json = new NfcReader().read(io, k8, k9);
                    }
                } catch (Throwable t) {
                    json = errorJson((isWrite ? "写" : "读") + "卡失败：" + t);
                } finally {
                    io.close();
                }
                deliver(isWrite ? "write" : "read", json);
            }
        }).start();
    }

    private void deliver(final String op, final String payload) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                busy = false;
                try {
                    String quoted = JSONObject.quote(payload);
                    String fn = "write".equals(op) ? "onAndroidNfcWriteResult" : "onAndroidNfcResult";
                    webView.evaluateJavascript(
                            "window." + fn + " && window." + fn + "(" + quoted + ")", null);
                } catch (Exception ignored) {
                }
            }
        });
    }

    private static String errorJson(String message) {
        JSONObject o = new JSONObject();
        try {
            o.put("error", message);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    private static String hexOrEmpty(byte[] k) {
        return k == null ? "" : Keys.toHex(k);
    }

    /** JS 侧 window.AndroidNfc */
    public class Bridge {

        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public String mode() {
            return currentMode();
        }

        @JavascriptInterface
        public boolean hasNfc() {
            return nfcAdapter != null && nfcAdapter.isEnabled();
        }

        @JavascriptInterface
        public String modeReason() {
            return modeReason();
        }

        @JavascriptInterface
        public boolean setMode(String m) {
            if ("auto".equals(m) || "nfc".equals(m) || "virtual".equals(m)) {
                forcedMode = m;
                pendingOp = null;
                pendingWriteSpec = null;
                pendingSince = 0L;
                rearmReaderMode();
                return true;
            }
            return false;
        }

        @JavascriptInterface
        public void startRead(String keysJson) {
            try {
                JSONObject obj = new JSONObject(keysJson == null ? "{}" : keysJson);
                lastK8 = Keys.hexToBytes(obj.optString("k8", ""), 6);
                lastK9 = Keys.hexToBytes(obj.optString("k9", ""), 6);
            } catch (Exception e) {
                lastK8 = null;
                lastK9 = null;
            }
            pendingWriteSpec = null;
            if ("virtual".equals(currentMode())) {
                runVirtual("read", null, lastK8, lastK9);
            } else {
                pendingOp = "read";
                pendingSince = System.currentTimeMillis();
                rearmReaderMode();
            }
        }

        @JavascriptInterface
        public void startWrite(String specJson) {
            String k8 = null;
            String k9 = null;
            try {
                JSONObject obj = new JSONObject(specJson == null ? "{}" : specJson);
                k8 = obj.optString("k8", "");
                k9 = obj.optString("k9", "");
                lastK8 = Keys.hexToBytes(k8, 6);
                lastK9 = Keys.hexToBytes(k9, 6);
            } catch (Exception e) {
                lastK8 = null;
                lastK9 = null;
            }
            if ("virtual".equals(currentMode())) {
                runVirtual("write", specJson, lastK8, lastK9);
            } else {
                pendingWriteSpec = specJson;
                pendingOp = "write";
                pendingSince = System.currentTimeMillis();
                rearmReaderMode();
            }
        }

        @JavascriptInterface
        public String writeStatus() {
            if (busy) return "busy";
            return pendingOp == null ? "idle" : "waiting";
        }

        @JavascriptInterface
        public void cancelPending() {
            pendingOp = null;
            pendingWriteSpec = null;
        }

        /** 虚拟卡整卡 hex（2048 字符）。 */
        @JavascriptInterface
        public String getDumpHex() {
            VirtualCardIo io = VirtualCardIo.open(MainActivity.this);
            return Keys.toHex(io.getDump());
        }

        /** 用 1024 字节 hex 覆盖虚拟卡（导入 dump）。 */
        @JavascriptInterface
        public boolean setDumpHex(String hex) {
            byte[] d = Keys.hexToBytes(hex, 1024);
            if (d == null) return false;
            VirtualCardIo io = VirtualCardIo.open(MainActivity.this);
            io.setDump(d);
            return true;
        }

        @JavascriptInterface
        public boolean resetVirtualCard() {
            VirtualCardIo io = VirtualCardIo.open(MainActivity.this);
            io.reset(MainActivity.this);
            return true;
        }

        /** 虚拟卡概要：UID / 水控1 / 水控2 余额（分）。 */
        @JavascriptInterface
        public String virtualInfo() {
            VirtualCardIo io = VirtualCardIo.open(MainActivity.this);
            JSONObject o = new JSONObject();
            try {
                byte[] d = io.getDump();
                byte[] b16 = new byte[16];
                byte[] b37 = new byte[16];
                System.arraycopy(d, 16 * 16, b16, 0, 16);
                System.arraycopy(d, 37 * 16, b37, 0, 16);
                o.put("uid", Keys.toHex(io.uid()));
                o.put("w1", Water.parseWater1Fen(b37));
                o.put("w2", Water.parseWater2Fen(b16));
                o.put("w1Valid", Water.water1SelfCheck(b37));
                o.put("w2Valid", Water.water2SelfCheck(b16));
                o.put("bytes", d.length);
            } catch (Exception ignored) {
            }
            return o.toString();
        }

        /** 虚拟卡尾块里的 S8/S9 KeyA（供页面自动回填）。 */
        @JavascriptInterface
        public String virtualKeys() {
            VirtualCardIo io = VirtualCardIo.open(MainActivity.this);
            JSONObject o = new JSONObject();
            try {
                o.put("k8", hexOrEmpty(io.trailerKeyA(8)));
                o.put("k9", hexOrEmpty(io.trailerKeyA(9)));
            } catch (Exception ignored) {
            }
            return o.toString();
        }

        /** 设备内自检（同步返回摘要，同时写 logcat）。 */
        @JavascriptInterface
        public String selfTest() {
            return SelfTest.run(MainActivity.this);
        }

        @JavascriptInterface
        public String version() {
            return "1.4-nfcwrite";
        }

        @JavascriptInterface
        public String ping() {
            return "ok";
        }
    }
}
