package android.content;

import android.content.res.AssetManager;

import java.io.File;

/** JVM 测试用 Context 桩。 */
public class Context {
    public File getFilesDir() {
        return null;
    }

    public AssetManager getAssets() {
        return null;
    }
}
