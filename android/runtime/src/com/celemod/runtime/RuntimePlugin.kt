package com.celemod.runtime

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.*
import android.provider.DocumentsContract
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.*
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

@TauriPlugin
class RuntimePlugin(private val activity: Activity) : Plugin(activity) {
    private val worker = Executors.newSingleThreadExecutor()
    private var installing = false
    @Volatile private var importingGame = false
    init { SteamBridge.initialize(activity.applicationContext) }
    override fun load(webView: WebView) {
        super.load(webView)
        // SteamVault owns credentials. Exclude the WebView's virtual form fields
        // from Android Autofill so submitting login cannot open a second save prompt.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        }
        @Suppress("DEPRECATION")
        webView.settings.apply { saveFormData = false; savePassword = false }
        val host = activity as? AppCompatActivity ?: return
        // Tauri disables WebView history navigation. Android Back must dismiss the
        // Steam sheet (or its confirmation step) / log viewer, not leave the manager underneath it.
        host.onBackPressedDispatcher.addCallback(host, object : OnBackPressedCallback(true) {
            private var handling = false
            override fun handleOnBackPressed() {
                if (handling) return
                handling = true
                webView.evaluateJavascript("""
                    (() => {
                        const sheet = document.querySelector('dialog.android-log-sheet[open], dialog.steam-sheet[open]');
                        if (!sheet) return false;
                        if (sheet.dispatchEvent(new Event('cancel', { cancelable: true }))) sheet.close();
                        return true;
                    })()
                """.trimIndent()) { handled ->
                    handling = false
                    if (handled != "true") {
                        isEnabled = false
                        host.onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })
    }
    override fun onResume() { super.onResume(); SteamBridge.recover(activity.applicationContext) }
    private fun gameRunning() = (activity.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager)
        .runningAppProcesses.orEmpty().any { it.uid == android.os.Process.myUid() && it.processName == activity.packageName + ":game" }
    private fun root() = File(activity.getExternalFilesDir(null), "games").apply { mkdirs() }
    @Command fun gameState(invoke: Invoke) {
        invoke.resolve(JSObject().put("running", gameRunning() || SteamBridge.launching) as JSObject)
    }
    private fun settingsFile() = File(activity.filesDir, "android-controls.json")
    private fun settings(): JSONObject = if (settingsFile().isFile) JSONObject(settingsFile().readText()) else JSONObject()
    private fun touchEnabled(value: JSONObject = settings()): Boolean = ControlProfile.touchEnabled(
        if (value.has("buttons") && !value.isNull("buttons")) value.optBoolean("buttons", false) else null,
        if (value.has("joystick") && !value.isNull("joystick")) value.optBoolean("joystick", false) else null,
    )
    private fun checkedPath(raw: String): File {
        val path = File(raw).canonicalFile
        require(path.toPath().startsWith(root().canonicalFile.toPath())) { "Game must be in ${root()}" }
        val segments = path.relativeTo(root().canonicalFile).invariantSeparatorsPath.split('/')
        require(segments.none {
            it.startsWith("Steam-") && it.contains(".download-")
        }) { "Steam 下载暂存目录不能启动或安装 Everest，请完成下载后选择正式游戏目录。" }
        require(segments.none {
            it.startsWith(GameImport.STAGING_PREFIX)
        }) { "游戏目录仍在导入中，请等待导入完成。" }
        return path
    }

    @Command fun info(invoke: Invoke) {
        val result = JSObject()
        // The gameplay buttons and direction controls are one virtual-keyboard
        // switch. Keep accepting the old settings file format and treat either
        // legacy flag as enabling the overlay.
        val touchEnabled = touchEnabled()
        result.put("gameRoot", root().absolutePath)
        result.put("joystick", touchEnabled)
        result.put("gameRumble", settings().optBoolean("gameRumble", false))
        result.put("runtime", "RotatingArtLauncher 2.1.1 / CoreCLR 10.0.4")
        invoke.resolve(result)
    }

    @Command fun systemAccentColor(invoke: Invoke) {
        val result = JSObject()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val color = activity.resources.getColor(android.R.color.system_accent1_200, activity.theme)
            result.put("color", String.format("#%06x", color and 0xFFFFFF))
        }
        invoke.resolve(result)
    }

    @Command fun configure(invoke: Invoke) {
        try {
            val args = invoke.getArgs()
            val value = settings()
            if (args.has("joystick") && !args.isNull("joystick")) {
                val enabled = args.getBoolean("joystick")
                value.put("joystick", enabled)
                // Keep the legacy field in sync for older game processes.
                value.put("buttons", enabled)
            }
            if (args.has("gameRumble") && !args.isNull("gameRumble")) value.put("gameRumble", args.getBoolean("gameRumble"))
            val temp = File(activity.filesDir, "android-controls.json.tmp")
            temp.writeText(value.toString())
            check(temp.renameTo(settingsFile())) { "Cannot save control settings" }
            info(invoke)
        } catch (e: Exception) { invoke.reject(e.message) }
    }

    @Command fun pickPackage(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/zip"
        }
        startActivityForResult(invoke, intent, "packageSelected")
    }

    @ActivityCallback fun packageSelected(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) { invoke.resolve(); return }
        worker.execute {
            var output: File? = null
            try {
                val inbox = File(activity.cacheDir, "package-imports").apply { mkdirs() }
                val filename = activity.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                } ?: "package.zip"
                // Preserve the Mod filename (blacklists refer to it), but never provider-controlled paths.
                require(filename.endsWith(".zip", true) && !filename.contains('/') && !filename.contains('\\')) { "Select a ZIP package" }
                val directory = File(inbox, java.util.UUID.randomUUID().toString()).apply { mkdirs() }
                val target = File(directory, filename)
                output = target
                activity.contentResolver.openInputStream(uri)!!.use { input ->
                    target.outputStream().use { out ->
                        val buffer = ByteArray(128 * 1024)
                        var total = 0L
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            total += n
                            require(total <= 2L * 1024 * 1024 * 1024) { "Package exceeds 2 GiB" }
                            out.write(buffer, 0, n)
                        }
                    }
                }
                invoke.resolve(JSObject().apply { put("path", target.absolutePath) })
            } catch (e: Exception) { output?.delete(); invoke.reject(e.message) }
        }
    }

    @Command fun pickGameDir(invoke: Invoke) {
        if (importingGame) {
            invoke.reject("正在导入游戏目录，请等待当前导入完成")
            return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivityForResult(invoke, intent, "gameDirSelected")
    }

    private fun queryTreeChildren(treeUri: Uri, docId: String): List<GameImport.TreeEntry> {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
        val columns = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
        )
        val entries = mutableListOf<GameImport.TreeEntry>()
        activity.contentResolver.query(childrenUri, columns, null, null, null)?.use { cursor ->
            while (cursor.moveToNext()) {
                val id = cursor.getString(0) ?: continue
                val name = cursor.getString(1) ?: continue
                val mime = cursor.getString(2)
                entries += GameImport.TreeEntry(
                    id = id,
                    name = name,
                    isDirectory = mime == DocumentsContract.Document.MIME_TYPE_DIR,
                )
            }
        }
        return entries
    }

    private fun queryTreeDocumentName(treeUri: Uri, docId: String): String? {
        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
        return activity.contentResolver.query(
            docUri,
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null,
        )?.use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    }

    @ActivityCallback fun gameDirSelected(invoke: Invoke, result: ActivityResult) {
        val treeUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || treeUri == null) {
            invoke.resolve()
            return
        }
        if (importingGame) {
            invoke.reject("正在导入游戏目录，请等待当前导入完成")
            return
        }
        importingGame = true
        worker.execute {
            var staging: File? = null
            try {
                val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val rootName = queryTreeDocumentName(treeUri, rootDocId) ?: rootDocId
                val (sourceDocId, targetName) = GameImport.resolveSourceRoot(rootDocId, rootName) {
                    queryTreeChildren(treeUri, it)
                } ?: throw IllegalArgumentException(
                    "所选目录不是有效的 Celeste 游戏目录（需要包含 Content 文件夹以及 Celeste.exe 或 Celeste.dll）。",
                )
                val gamesRoot = root()
                val stagingDir = File(gamesRoot, "${GameImport.STAGING_PREFIX}${java.util.UUID.randomUUID()}")
                check(stagingDir.mkdirs()) { "无法创建游戏导入临时目录" }
                staging = stagingDir
                val stagingRootPath = stagingDir.canonicalFile.toPath()
                val buffer = ByteArray(128 * 1024)
                var totalBytes = 0L
                var totalFiles = 0

                fun copyTree(docId: String, targetDir: File, depth: Int) {
                    require(depth <= GameImport.MAX_DEPTH) { "目录层级过深，无法导入" }
                    for (entry in queryTreeChildren(treeUri, docId)) {
                        require(GameImport.isSafeSegment(entry.name)) { "目录包含无效文件名：${entry.name}" }
                        val child = File(targetDir, entry.name)
                        require(child.canonicalFile.toPath().startsWith(stagingRootPath)) {
                            "目录包含不安全路径：${entry.name}"
                        }
                        if (entry.isDirectory) {
                            if (!child.isDirectory) check(child.mkdirs()) { "无法创建目录：${entry.name}" }
                            copyTree(entry.id, child, depth + 1)
                        } else {
                            totalFiles++
                            require(totalFiles <= GameImport.MAX_FILES) { "所选目录文件数量过多" }
                            val fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.id)
                            activity.contentResolver.openInputStream(fileUri)?.use { input ->
                                child.outputStream().use { out ->
                                    while (true) {
                                        val count = input.read(buffer)
                                        if (count < 0) break
                                        totalBytes += count
                                        require(totalBytes <= GameImport.MAX_TOTAL_BYTES) { "所选游戏目录超过大小限制" }
                                        out.write(buffer, 0, count)
                                    }
                                }
                            } ?: throw java.io.IOException("无法读取文件：${entry.name}")
                        }
                    }
                }

                copyTree(sourceDocId, stagingDir, 0)
                val destination = GameImport.uniqueTargetDirectory(gamesRoot, targetName)
                check(stagingDir.renameTo(destination)) { "无法完成游戏目录导入" }
                staging = null
                invoke.resolve(JSObject().apply { put("path", destination.absolutePath) })
            } catch (e: Exception) {
                staging?.deleteRecursively()
                invoke.reject(e.message ?: "导入游戏目录失败")
            } finally {
                importingGame = false
            }
        }
    }

    @Command fun launch(invoke: Invoke) {
        try {
            check(!installing) { "Everest installation is still running" }
            check(!SteamBridge.launching) { "游戏正在准备启动，请查看同步进度" }
            check(!gameRunning()) { "Game is already running. Exit the game before starting another session." }
            val args = invoke.getArgs()
            val path = checkedPath(args.getString("path"))
            val waitForSync = SteamBridge.busy
            if (waitForSync) {
                val status = SteamBridge.status(activity.applicationContext)
                check(status.optString("operation") == "sync" && status.optString("game") == path.absolutePath) {
                    "请等待 Steam 下载或其他游戏的云存档同步完成"
                }
            }
            require(File(path, "Content").isDirectory) { "Missing game Content directory; deploy your own game first" }
            if (File(path, ".celemod-steam.json").exists()) {
                require(File(path, "Celeste.dll").isFile) { "Steam 资源已下载；请先在 Everest 页面安装 Android 兼容的 Everest。" }
            }
            SteamBridge.launching = true
            SteamBridge.launchStage = if (waitForSync) "waiting-sync" else "preparing"
            worker.execute {
                try {
                    if (waitForSync) {
                        val deadline = System.currentTimeMillis() + 92 * 60_000L
                        while (SteamBridge.busy) {
                            check(System.currentTimeMillis() < deadline) { "等待云存档同步超时，请重试" }
                            Thread.sleep(200)
                        }
                        val status = SteamBridge.status(activity.applicationContext)
                        check(status.optString("stage") == "complete") {
                            status.optString("message", "云存档尚未同步完成，请重试")
                        }
                    }
                    SteamBridge.beforeLaunch(activity.applicationContext, path)
                    SteamBridge.launchStage = "preparing"
                    RuntimeHost.prepare(activity)
                    val touchEnabled = touchEnabled()
                    val intent = Intent(activity, GameActivity::class.java)
                        .putExtra("path", path.absolutePath)
                        .putExtra("origin", args.optBoolean("origin"))
                        .putExtra("legacyLoader", args.optBoolean("legacyLoader"))
                        .putExtra("buttons", touchEnabled)
                        .putExtra("joystick", touchEnabled)
                        .putExtra("gameRumble", settings().optBoolean("gameRumble", false))
                    SteamBridge.launchStage = "starting"
                    activity.runOnUiThread {
                        try {
                            activity.startActivity(intent)
                            SteamBridge.watchGame(activity.applicationContext)
                            invoke.resolve(JSObject().put("started", true) as JSObject)
                        } catch (e: Exception) { SteamBridge.launching = false; invoke.reject(e.message) }
                    }
                } catch (e: Exception) { SteamBridge.launching = false; invoke.reject(e.message) }
            }
        } catch (e: Exception) { invoke.reject(e.message) }
    }

    @Command fun canInstall(invoke: Invoke) {
        if (gameRunning() || installing || SteamBridge.busy || SteamBridge.launching) invoke.reject("Exit the game / wait for the current installer or Steam operation before installing Everest")
        else invoke.resolve()
    }

    @Command fun openUrl(invoke: Invoke) {
        try {
            val uri = android.net.Uri.parse(invoke.getArgs().getString("url"))
            require(uri.scheme in listOf("http", "https")) { "Android can open only web links here; manage local files inside CeleMod" }
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
            invoke.resolve()
        } catch (e: Exception) { invoke.reject(e.message) }
    }

    @Command fun openMiaoNetAuth(invoke: Invoke) {
        try {
            val uri = android.net.Uri.parse(invoke.getArgs().getString("url"))
            require(uri.scheme == "https" && uri.host == "bbs.celemiao.com" &&
                uri.path == "/oauth/authorize") { "Invalid MiaoNet authorization URL" }
            androidx.core.content.ContextCompat.startForegroundService(activity,
                Intent(activity, MiaoNetAuthService::class.java))
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
            invoke.resolve()
        } catch (e: Exception) {
            activity.stopService(Intent(activity, MiaoNetAuthService::class.java))
            invoke.reject(e.message)
        }
    }

    @Command fun finishMiaoNetAuth(invoke: Invoke) {
        activity.stopService(Intent(activity, MiaoNetAuthService::class.java))
        invoke.resolve()
    }

    @Command fun installEverest(invoke: Invoke) {
        try {
            check(!installing) { "An installer is already running" }
            check(!gameRunning() && !SteamBridge.busy && !SteamBridge.launching) { "请先退出游戏，等待 Steam 操作完成" }
            val path = checkedPath(invoke.getArgs().getString("path"))
            require(path.name == "MiniInstaller.dll" && path.isFile) { "Missing MiniInstaller.dll" }
            val requestId = invoke.getArgs().optString("requestId", "legacy")
            require(requestId.matches(Regex("[a-zA-Z0-9-]{1,80}"))) { "Invalid installer request" }
            installing = true
            worker.execute {
                try {
                    val logs = File(activity.getExternalFilesDir(null), "logs").apply { mkdirs() }
                    File(logs, "installer.log").writeText("[CeleMod] Preparing Android runtime.\n")
                    File(logs, "installer-session").writeText(requestId)
                    RuntimeHost.prepare(activity)
                    val handler = Handler(Looper.getMainLooper())
                    var completed = false
                    val receiver = object : ResultReceiver(handler) {
                        override fun onReceiveResult(code: Int, data: Bundle?) {
                            if (completed) return
                            completed = true
                            // The service exits its process after sending the result. Do
                            // not let an immediate retry reuse that retiring CoreCLR host.
                            handler.postDelayed({
                                installing = false
                                if (code == 0) invoke.resolve() else invoke.reject(data?.getString("error") ?: "Installer failed: $code")
                            }, 750)
                        }
                    }
                    activity.startService(Intent(activity, InstallerService::class.java)
                        .putExtra("path", path.absolutePath).putExtra("receiver", receiver))
                    val serviceStarted = SystemClock.elapsedRealtime()
                    var processSeen = false
                    val monitor = object : Runnable {
                        override fun run() {
                            if (completed) return
                            val running = (activity.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager)
                                .runningAppProcesses.orEmpty().any {
                                    it.uid == Process.myUid() && it.processName == activity.packageName + ":installer"
                                }
                            processSeen = processSeen || running
                            if (!running && (processSeen || SystemClock.elapsedRealtime() - serviceStarted > 30_000)) {
                                completed = true
                                installing = false
                                invoke.reject("Android installer process exited unexpectedly. See the installer log for details.")
                            } else handler.postDelayed(this, 1000)
                        }
                    }
                    handler.postDelayed(monitor, 1000)
                    handler.postDelayed({
                        if (!completed) {
                            completed = true
                            activity.stopService(Intent(activity, InstallerService::class.java))
                            handler.postDelayed({
                                installing = false
                                invoke.reject("MiniInstaller timed out after 15 minutes and was stopped. Installation may be incomplete; see the installer log.")
                            }, 750)
                        }
                    }, 900_000)
                } catch (e: Exception) { installing = false; invoke.reject(e.message) }
            }
        } catch (e: Exception) { invoke.reject(e.message) }
    }

    @Command fun steam(invoke: Invoke) {
        try {
            val args = invoke.getArgs()
            if (args.optString("action") !in listOf("status", "guard", "cancel")) check(!installing) { "请等待 Everest 安装完成" }
            val result = SteamBridge.command(activity.applicationContext, args)
            invoke.resolve(JSObject(result.toString()))
        } catch (e: Exception) { invoke.reject(e.message) }
    }
}
