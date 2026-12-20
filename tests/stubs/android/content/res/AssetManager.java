package android.content.res;

import java.io.IOException;
import java.io.InputStream;

/** JVM 测试用 AssetManager 桩。 */
public class AssetManager {
    public InputStream open(String name) throws IOException {
        throw new IOException("asset not found: " + name);
    }
}
