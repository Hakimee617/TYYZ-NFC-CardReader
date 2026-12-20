# ============================================================
# TYYZ 读卡 · 手机 NFC 写水控余额版 —— 一键构建脚本
#   依赖：Node.js 18+、JDK 17+（javac/java）、首次需联网下载 Android SDK 组件
#   用法：pwsh -File build.ps1 [-Force]
#   产物：dist/TYYZ-cardreader-1.4.apk
# ============================================================
param(
    [switch]$SkipTests,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root

$btDir  = Join-Path $root 'tools\android-14'          # build-tools 34 解压目录（zip 内部目录名为 android-14）
$jar    = Join-Path $root 'tools\android-34\android.jar'
$btZip  = Join-Path $root 'tools\build-tools_r34-windows.zip'
$plZip  = Join-Path $root 'tools\platform-34-ext7_r03.zip'
$ks     = Join-Path $root 'keystore\release.jks'
$ksPass = 'tyyz123456'
$outApk = Join-Path $root 'dist\TYYZ-cardreader-1.4.apk'

Write-Host '== 1. 检查工具链 ==' -ForegroundColor Cyan
foreach ($cmd in @('node', 'javac', 'java')) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "缺少命令：$cmd" }
}
node -v
(& javac -version 2>&1) | Out-String

Write-Host '== 2. 准备 Android SDK 组件 ==' -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path (Join-Path $root 'tools'), (Join-Path $root 'build'), (Join-Path $root 'dist') | Out-Null
$downloads = @(
    @{ url = 'https://dl.google.com/android/repository/build-tools_r34-windows.zip'; file = $btZip; sha1 = '62cfde1b6fcc3ad12a4d2ba1b537e752768bfd47' },
    @{ url = 'https://dl.google.com/android/repository/platform-34-ext7_r03.zip'; file = $plZip; sha1 = '' }
)
foreach ($d in $downloads) {
    if (Test-Path $d.file) { Write-Host "已存在：$($d.file)" }
    else {
        Write-Host "下载：$($d.url)"
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -Uri $d.url -OutFile $d.file -UseBasicParsing
    }
    if ($d.sha1) {
        $h = (Get-FileHash -Path $d.file -Algorithm SHA1).Hash.ToLower()
        if ($h -ne $d.sha1) { throw "SHA1 校验失败：$($d.file)" }
    }
}
if (-not (Test-Path $btDir)) { Expand-Archive -Path $btZip -DestinationPath (Join-Path $root 'tools') -Force }
if (-not (Test-Path $jar))   { Expand-Archive -Path $plZip -DestinationPath (Join-Path $root 'tools') -Force }
if (-not (Test-Path $jar)) { throw '找不到 android.jar' }

Write-Host '== 3. 编译 Java（--release 8，避免 JDK 新版 class 属性与 d8 冲突）==' -ForegroundColor Cyan
$classes = Join-Path $root 'build\classes'
Remove-Item -Recurse -Force $classes -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $classes | Out-Null
$javaFiles = Get-ChildItem -Path (Join-Path $root 'src\app\src\main\java') -Recurse -Filter *.java | Select-Object -Expand FullName
& javac -encoding UTF-8 --release 8 -classpath $jar -d $classes $javaFiles 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw 'javac 失败' }

Write-Host '== 4. 去掉 JDK 25 才会写出的 MethodParameters 属性（d8 34 会崩）==' -ForegroundColor Cyan
node (Join-Path $root 'tools\strip_methodparameters.mjs') $classes

Write-Host '== 5. d8 生成 classes.dex ==' -ForegroundColor Cyan
$dexDir = Join-Path $root 'build\dex'
Remove-Item -Recurse -Force $dexDir -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $dexDir | Out-Null
$classFiles = Get-ChildItem -Path $classes -Recurse -Filter *.class | Select-Object -Expand FullName
& (Join-Path $btDir 'd8.bat') --release --min-api 21 --lib $jar --output $dexDir $classFiles 2>&1 | Out-String
if ($LASTEXITCODE -ne 0 -or -not (Test-Path (Join-Path $dexDir 'classes.dex'))) { throw 'd8 失败' }

Write-Host '== 6. 单元测试（算法 / 跨实现对照）==' -ForegroundColor Cyan
if (-not $SkipTests) {
    $tc = Join-Path $root 'build\test-classes'
    Remove-Item -Recurse -Force $tc -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $tc | Out-Null
    $testSrcs = @(
        (Join-Path $root 'src\app\src\main\java\top\tyyz2415\cardreader\Keys.java'),
        (Join-Path $root 'src\app\src\main\java\top\tyyz2415\cardreader\Water.java'),
        (Join-Path $root 'tests\ChecksTest.java')
    )
    & javac -encoding UTF-8 -d $tc $testSrcs 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw '测试编译失败' }
    & java -cp $tc ChecksTest (Join-Path $root 'tests\fixtures\demo.dump') (Join-Path $root 'build\test-vectors.json') 2>&1 | Select-Object -Last 2 | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'Java 单元测试失败' }
    node (Join-Path $root 'tests\js-harness.mjs') $root 2>&1 | Select-Object -Last 2 | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'JS 对照测试失败' }

    Write-Host '== 6b. 虚拟卡 JVM 测试 ==' -ForegroundColor Cyan
    $vc = Join-Path $root 'build\vcard-classes'
    Remove-Item -Recurse -Force $vc -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $vc | Out-Null
    $c = Join-Path $root 'src\app\src\main\java\top\tyyz2415\cardreader'
    $vcSrcs = @(
        (Join-Path $root 'tests\stubs\android\util\Log.java'),
        (Join-Path $root 'tests\stubs\android\content\Context.java'),
        (Join-Path $root 'tests\stubs\android\content\res\AssetManager.java'),
        (Join-Path $c 'CardIo.java'),
        (Join-Path $c 'VirtualCardIo.java'),
        (Join-Path $c 'Keys.java'),
        (Join-Path $c 'Water.java'),
        (Join-Path $root 'tests\VCardTest.java')
    )
    & javac -encoding UTF-8 -d $vc $vcSrcs 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw '虚拟卡测试编译失败' }
    & java -cp $vc VCardTest (Join-Path $root 'tests\fixtures\demo.dump') 2>&1 | Select-Object -Last 2 | Out-String
    if ($LASTEXITCODE -ne 0) { throw '虚拟卡测试失败' }
}

Write-Host '== 7. 重打包 base.apk（保留 Manifest/资源，替换 dex 与 assets）==' -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $root 'base.apk'))) { throw '缺少 base.apk：请把上游原版 APK 放到仓库根目录并命名为 base.apk' }
node (Join-Path $root 'tools\pack.mjs') (Join-Path $root 'base.apk') (Join-Path $dexDir 'classes.dex') (Join-Path $root 'src\web') (Join-Path $root 'build\unsigned.apk') 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw '重打包失败' }

Write-Host '== 8. zipalign ==' -ForegroundColor Cyan
& (Join-Path $btDir 'zipalign.exe') -f -p 4 (Join-Path $root 'build\unsigned.apk') (Join-Path $root 'build\aligned.apk') 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }

Write-Host '== 9. 签名（v1+v2+v3）==' -ForegroundColor Cyan
if (-not (Test-Path $ks)) {
    & keytool -genkeypair -keystore $ks -storetype PKCS12 -alias tyyz -keyalg RSA -keysize 2048 -validity 3650 `
        -dname "CN=TYYZ, OU=ICSystem, O=TYYZ, L=CN, C=CN" -storepass $ksPass -keypass $ksPass 2>&1 | Out-String
}
& (Join-Path $btDir 'apksigner.bat') sign --ks $ks --ks-pass "pass:$ksPass" --key-pass "pass:$ksPass" `
    --ks-key-alias tyyz --v1-signer-name NFCWRITE --min-sdk-version 21 `
    --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true `
    --out $outApk (Join-Path $root 'build\aligned.apk') 2>&1 | Select-Object -Last 2 | Out-String
if ($LASTEXITCODE -ne 0) { throw '签名失败' }

Write-Host '== 10. 验收 ==' -ForegroundColor Cyan
& (Join-Path $btDir 'apksigner.bat') verify -v $outApk 2>&1 | Select-Object -First 8 | Out-String
if ($LASTEXITCODE -ne 0) { throw 'apksigner verify 失败' }
& (Join-Path $btDir 'zipalign.exe') -c -v 4 $outApk 2>&1 | Select-Object -Last 1 | Out-String
node (Join-Path $root 'tests\apk-verify.mjs') (Join-Path $root 'base.apk') $outApk (Join-Path $root 'src\web') 2>&1 | Select-Object -Last 2 | Out-String
if ($LASTEXITCODE -ne 0) { throw '静态验收失败' }

Get-Item $outApk | Select-Object FullName, Length | Format-List | Out-String
Write-Host '构建完成 ✔' -ForegroundColor Green
