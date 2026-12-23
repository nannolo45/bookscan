package app.bookscan

import android.content.Context
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Settings as a short list of sections. Closed, each one shows its current value in a line;
 * tapping it opens the choices in place.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(vm: BookViewModel) {
    val saved by vm.settings.collectAsStateWithLifecycle()
    val update by vm.update.collectAsStateWithLifecycle()
    val onServer = saved.processing == "server"

    Column(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
        TopAppBar(
            title = { Text("Settings", fontWeight = FontWeight.Bold) },
            navigationIcon = { IconButton({ vm.go(Screen.Library) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Paper, titleContentColor = Ink, navigationIconContentColor = Ink),
        )
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
            GroupLabel("Books")
            Group {
                Section(Icons.Default.Memory, "Where to process books", if (onServer) "On my server" else "On this phone") {
                    ProcessingSection(vm, saved)
                }
                if (onServer) {
                    HorizontalDivider(color = Line)
                    Section(Icons.Default.Dns, "My server",
                        if (saved.useServer) saved.serverUrl.substringAfter("://") else "Not paired yet",
                        attention = !saved.useServer, startOpen = !saved.useServer) { ServerSection(vm, saved) }
                }
                HorizontalDivider(color = Line)
                Section(Icons.AutoMirrored.Filled.MenuBook, "Reading the words", when (saved.reader) {
                    "claude-code" -> "My Claude plan"
                    "claude" -> "Claude with an API key"
                    else -> "Free OCR"
                }) { ReaderSection(vm, saved) }
            }
            GroupLabel("App")
            Group {
                Section(Icons.Default.Palette, "Appearance", THEMES.first { it.first == saved.theme }.second) {
                    AppearanceSection(vm, saved)
                }
                HorizontalDivider(color = Line)
                val available = update as? Updater.State.Available
                Section(Icons.Default.SystemUpdate, "App updates",
                    available?.let { "Version ${it.release.versionName} is available" } ?: "Version ${BuildConfig.VERSION_NAME}",
                    attention = available != null) { UpdateSection(vm, saved) }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

private val THEMES = listOf("system" to "Like the phone", "light" to "Light", "dark" to "Dark")

// ------------------------------------------------------------------ Sections

@Composable
private fun ProcessingSection(vm: BookViewModel, saved: Settings) {
    ChoiceRow("On this phone", "Works anywhere, no setup. Slower for big books.", saved.processing == "phone") {
        vm.saveSettings(saved.copy(processing = "phone", reader = "ocr"))
    }
    ChoiceRow("On my server", "Your computer or NAS does the work. Faster, and rebuilds tables.", saved.processing == "server") {
        vm.saveSettings(saved.copy(processing = "server"))
    }
}

@Composable
private fun ServerSection(vm: BookViewModel, saved: Settings) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var url by rememberSaveable(saved.serverUrl) { mutableStateOf(saved.serverUrl) }
    var token by rememberSaveable(saved.token) { mutableStateOf(saved.token) }
    var away by rememberSaveable(saved.awayUrl) { mutableStateOf(saved.awayUrl) }
    var byHand by rememberSaveable { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<String?>(null) }
    val edited = url != saved.serverUrl || token != saved.token || away != saved.awayUrl

    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Hint("The phone must reach the server: same Wi-Fi at home, or a VPN such as Tailscale when you are away.")
        if (saved.useServer) WideOutlinedButton("Scan a new pairing code", Icons.Default.QrCodeScanner) { scanPairingCode(context, vm) }
        else Button({ scanPairingCode(context, vm) }, Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(14.dp)) {
            Icon(Icons.Default.QrCodeScanner, null); Spacer(Modifier.width(8.dp)); Text("Scan pairing code")
        }
        TextButton({ byHand = !byHand }, contentPadding = PaddingValues(horizontal = 4.dp)) {
            Text(if (byHand) "Hide the addresses" else if (saved.useServer) "Edit the addresses" else "Type the address instead")
        }
        if (byHand) {
            OutlinedTextField(url, { url = it }, Modifier.fillMaxWidth(), label = { Text("Server address") },
                placeholder = { Text("http://192.168.1.50:8765") }, singleLine = true)
            OutlinedTextField(token, { token = it }, Modifier.fillMaxWidth(), label = { Text("Token") },
                singleLine = true, visualTransformation = PasswordVisualTransformation())
            OutlinedTextField(away, { away = it }, Modifier.fillMaxWidth(), label = { Text("Away address (optional)") },
                placeholder = { Text("http://100.x.y.z:18765") }, singleLine = true,
                supportingText = { Text("Used when the home address can't be reached, e.g. your NAS's Tailscale address. Same port.") })
        }
        if (saved.useServer || byHand) WideOutlinedButton(
            if (testing) "Testing…" else if (edited) "Save and test" else "Test the connection", enabled = !testing) {
            vm.saveSettings(saved.copy(serverUrl = url, token = token, awayUrl = away))
            testing = true; result = null
            scope.launch { result = vm.testServer(Settings.load(context)); testing = false }
        }
        result?.let { Outcome(it, ok = it.startsWith("Connected")) }
    }
}

private fun scanPairingCode(context: Context, vm: BookViewModel) {
    fun say(text: String) = Toast.makeText(context, text, Toast.LENGTH_LONG).show()
    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    GmsBarcodeScanning.getClient(context, options).startScan()
        .addOnSuccessListener { say(if (vm.pair(it.rawValue ?: "")) "Paired with your server" else "That is not a Bookscan pairing code") }
        .addOnFailureListener { say("Scanner not available: ${it.message}") }
}

@Composable
private fun ReaderSection(vm: BookViewModel, saved: Settings) {
    val onServer = saved.processing == "server"
    if (!onServer) Hint("Claude reads pages on your server. Choosing Claude switches processing to \"On my server\".",
        Modifier.padding(horizontal = 16.dp))
    ChoiceRow("Free OCR", "No cost. Expect some misread words on photos.", saved.reader == "ocr") {
        vm.saveSettings(saved.copy(reader = "ocr"))
    }
    ChoiceRow("My Claude plan", "Uses your Pro, Max or Ultra plan, no API key. The server needs your token from " +
        "`claude setup-token` in CLAUDE_CODE_OAUTH_TOKEN.", saved.reader == "claude-code") {
        vm.saveSettings(saved.copy(reader = "claude-code", processing = "server"))
    }
    ChoiceRow("Claude with an API key", "Same reading, billed per page to the server's ANTHROPIC_API_KEY.", saved.reader == "claude") {
        vm.saveSettings(saved.copy(reader = "claude", processing = "server"))
    }
    if (onServer && saved.reader != "ocr") {
        val scope = rememberCoroutineScope()
        var result by remember(saved.reader) { mutableStateOf<String?>(null) }
        var checking by remember { mutableStateOf(false) }
        Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            WideOutlinedButton(if (checking) "Checking… (up to a minute)" else "Check Claude on the server", enabled = !checking) {
                checking = true; result = null
                scope.launch { result = vm.checkServerClaude(saved); checking = false }
            }
            result?.let { Outcome(it, ok = it.startsWith("✓")) }
        }
    }
}

@Composable
private fun AppearanceSection(vm: BookViewModel, saved: Settings) {
    for ((key, label) in THEMES) ChoiceRow(label, null, saved.theme == key) { vm.saveSettings(saved.copy(theme = key)) }
}

@Composable
private fun UpdateSection(vm: BookViewModel, saved: Settings) {
    val state by vm.update.collectAsStateWithLifecycle()
    val s = state
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Hint(when (s) {
            Updater.State.Idle -> "Checks GitHub for a new version each time the app opens."
            Updater.State.Checking -> "Checking for updates…"
            Updater.State.UpToDate -> "You have the latest version."
            is Updater.State.Available -> "You have version ${BuildConfig.VERSION_NAME}."
            is Updater.State.Downloading -> "Downloading version ${s.release.versionName}… ${s.percent}%"
            Updater.State.Installing -> "Installing…"
            is Updater.State.Failed -> s.message
        }, color = if (s is Updater.State.Failed) Accent else Muted)
        when (s) {
            is Updater.State.Available -> Button({ vm.installUpdate(s.release) }, Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(14.dp)) { Text("Update now") }
            Updater.State.Checking, is Updater.State.Downloading, Updater.State.Installing -> {}
            else -> WideOutlinedButton("Check for updates", onClick = vm::checkForUpdate)
        }
    }
    ReopenRow(vm, saved)
}

/** On only when it can really happen: wanted, and allowed by Android (looked up again on coming back to the app). */
@Composable
private fun ReopenRow(vm: BookViewModel, saved: Settings) {
    val context = LocalContext.current
    var allowed by remember { mutableStateOf(Updater.canReopen(context)) }
    LifecycleResumeEffect(Unit) { allowed = Updater.canReopen(context); onPauseOrDispose {} }
    val on = allowed && saved.reopenAfterUpdate
    Row(Modifier.fillMaxWidth().padding(top = 6.dp).toggleable(on, role = Role.Switch) { want ->
        vm.saveSettings(saved.copy(reopenAfterUpdate = want))
        if (want && !allowed) Updater.askToAllowReopen(context)
    }.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text("Reopen after an update", fontWeight = FontWeight.Medium, color = Ink)
            Text(if (allowed) "Bookscan opens again by itself once the new version is installed."
                 else "Android needs your OK once: turn this on, then allow Bookscan to display over other apps.",
                fontSize = 13.sp, color = Muted)
        }
        Switch(on, null)
    }
}

/** Shown on the library screen only while there is a new version to install. */
@Composable
fun UpdateBanner(vm: BookViewModel) {
    val state by vm.update.collectAsStateWithLifecycle()
    val s = state
    if (s !is Updater.State.Available && s !is Updater.State.Downloading && s !is Updater.State.Installing) return
    Row(Modifier.fillMaxWidth().padding(bottom = 16.dp).clip(RoundedCornerShape(14.dp)).background(CardBg)
        .border(1.dp, Accent, RoundedCornerShape(14.dp)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Default.SystemUpdate, null, tint = Accent)
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            Text("New version available", fontWeight = FontWeight.SemiBold, color = Ink)
            Text(when (s) {
                is Updater.State.Available -> "Version ${s.release.versionName}"
                is Updater.State.Downloading -> "Downloading… ${s.percent}%"
                else -> "Installing…"
            }, fontSize = 13.sp, color = Muted)
        }
        if (s is Updater.State.Available) Button({ vm.installUpdate(s.release) }, shape = RoundedCornerShape(12.dp)) { Text("Update") }
    }
}

// ------------------------------------------------------------------ Building blocks

@Composable
private fun GroupLabel(text: String) {
    Text(text.uppercase(), color = Muted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.sp,
        modifier = Modifier.padding(start = 4.dp, top = 18.dp, bottom = 8.dp))
}

@Composable
private fun Group(content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(CardBg).border(1.dp, Line, shape), content = content)
}

/** A row with its current value that opens and closes on tap. [attention] marks a value that needs the user. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Section(
    icon: ImageVector, title: String, value: String, attention: Boolean = false, startOpen: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    var open by rememberSaveable(key = "section $title") { mutableStateOf(startOpen) }
    val turn by animateFloatAsState(if (open) 180f else 0f, label = "chevron")
    val view = remember { BringIntoViewRequester() }
    var tapped by remember { mutableStateOf(false) }
    // Opening a section low on the screen scrolls it into view, once it has its full height.
    LaunchedEffect(open) { if (open && tapped) { delay(350); view.bringIntoView() } }
    Column(Modifier.bringIntoViewRequester(view)) {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { tapped = true; open = !open }
            .semantics { stateDescription = if (open) "Open" else "Closed" }
            .padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = if (attention) Accent else Muted)
            Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
                Text(title, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = Ink)
                Text(value, fontSize = 13.sp, color = if (attention) Accent else Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Icon(Icons.Default.ExpandMore, null, Modifier.rotate(turn), tint = Muted)
        }
        AnimatedVisibility(open) { Column(Modifier.fillMaxWidth().padding(bottom = 14.dp), content = content) }
    }
}

@Composable
private fun ChoiceRow(title: String, sub: String?, selected: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onClick)
        .padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected, null, Modifier.size(24.dp))
        Column(Modifier.padding(start = 14.dp)) {
            Text(title, fontWeight = FontWeight.Medium, color = Ink)
            if (sub != null) Text(sub, fontSize = 13.sp, color = Muted)
        }
    }
}

@Composable
private fun WideOutlinedButton(text: String, icon: ImageVector? = null, enabled: Boolean = true, onClick: () -> Unit) {
    OutlinedButton(onClick, Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(14.dp), enabled = enabled) {
        if (icon != null) { Icon(icon, null, tint = Ink); Spacer(Modifier.width(8.dp)) }
        Text(text, color = if (enabled) Ink else Muted)
    }
}

@Composable
private fun Hint(text: String, modifier: Modifier = Modifier, color: androidx.compose.ui.graphics.Color = Muted) {
    Text(text, modifier, color = color, fontSize = 13.sp)
}

@Composable
private fun Outcome(text: String, ok: Boolean) {
    Text(text, fontSize = 14.sp, color = if (ok) LocalPalette.current.success else Accent)
}
