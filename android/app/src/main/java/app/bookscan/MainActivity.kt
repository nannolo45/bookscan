package app.bookscan

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** The app's colours, one set for light mode and one for dark mode. */
data class Palette(
    val paper: Color, val card: Color, val ink: Color, val muted: Color, val line: Color,
    val accent: Color, val chip: Color, val success: Color, val idle: Color,
)

private val LightPalette = Palette(
    paper = Color(0xFFF6F5F1), card = Color.White, ink = Color(0xFF1C1F24), muted = Color(0xFF5B6068),
    line = Color(0xFFE2E0D8), accent = Color(0xFFB4410F), chip = Color(0xFFEAE7DF),
    success = Color(0xFF2E7D46), idle = Color(0xFFB9B6AD),
)
private val DarkPalette = Palette(
    paper = Color(0xFF121417), card = Color(0xFF1C1F24), ink = Color(0xFFECEAE4), muted = Color(0xFFA4A8AF),
    line = Color(0xFF30343B), accent = Color(0xFFE8834A), chip = Color(0xFF262A30),
    success = Color(0xFF6FCF8E), idle = Color(0xFF5A5F67),
)

val LocalPalette = staticCompositionLocalOf<Palette> { LightPalette }
private val Paper @Composable get() = LocalPalette.current.paper
private val CardBg @Composable get() = LocalPalette.current.card
private val Ink @Composable get() = LocalPalette.current.ink
private val Muted @Composable get() = LocalPalette.current.muted
private val Line @Composable get() = LocalPalette.current.line
private val Accent @Composable get() = LocalPalette.current.accent

@Composable
fun BookscanTheme(theme: String, content: @Composable () -> Unit) {
    val dark = when (theme) { "dark" -> true; "light" -> false; else -> isSystemInDarkTheme() }
    val p = if (dark) DarkPalette else LightPalette
    val scheme = if (dark) darkColorScheme(
        primary = p.accent, onPrimary = Color(0xFF121417), background = p.paper, surface = p.card,
        onBackground = p.ink, onSurface = p.ink, outline = Color(0xFF4A4F57), surfaceContainerHigh = p.card,
    ) else lightColorScheme(
        primary = p.accent, onPrimary = Color.White, background = p.paper, surface = p.card,
        onBackground = p.ink, onSurface = p.ink, outline = Color(0xFFCFCBC0),
    )
    CompositionLocalProvider(LocalPalette provides p) { MaterialTheme(colorScheme = scheme, content = content) }
}

private val LANGUAGES = listOf("en" to "English", "it" to "Italiano", "fr" to "Français", "de" to "Deutsch", "es" to "Español")

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val vm: BookViewModel = viewModel()
            val settings by vm.settings.collectAsStateWithLifecycle()
            LaunchedEffect(Unit) { handleLink(vm, intent) }
            BookscanTheme(settings.theme) { App(vm) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        recreate()
    }

    /** Opening a bookscan://pair link (e.g. the server's QR code scanned with the camera app) pairs the app. */
    private fun handleLink(vm: BookViewModel, intent: Intent?) {
        val link = intent?.data?.toString() ?: return
        if (vm.pair(link)) {
            Toast.makeText(this, "Paired with your server", Toast.LENGTH_LONG).show()
            vm.go(Screen.Settings)
        }
    }
}

@Composable
fun App(vm: BookViewModel = viewModel()) {
    val screen by vm.screen.collectAsStateWithLifecycle()
    val error by vm.error.collectAsStateWithLifecycle()
    Surface(Modifier.fillMaxSize(), color = Paper) {
        when (val s = screen) {
            Screen.Library -> LibraryScreen(vm)
            is Screen.Pages -> vm.book(s.bookId)?.let { PagesScreen(vm, it) }
            is Screen.Digitizing -> DigitizeScreen(vm)
            is Screen.Result -> vm.book(s.bookId)?.let { ResultScreen(vm, it) }
            is Screen.Board -> BoardScreen(s.bookId?.let { vm.book(it) }) { vm.go(s.bookId?.let { Screen.Result(it) } ?: Screen.Library) }
            Screen.Settings -> SettingsScreen(vm)
        }
    }
    if (screen != Screen.Library && screen !is Screen.Digitizing && screen !is Screen.Board) BackHandler { vm.go(Screen.Library) }
    error?.let {
        AlertDialog(onDismissRequest = vm::dismissError, confirmButton = { TextButton(vm::dismissError) { Text("OK") } },
            title = { Text("Something went wrong") }, text = { Text(it) })
    }
}

/** Opens Google's document scanner and hands back the page images. */
@Composable
fun rememberScanner(onPages: (List<android.net.Uri>) -> Unit): () -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
        if (r.resultCode == Activity.RESULT_OK) {
            val pages = GmsDocumentScanningResult.fromActivityResultIntent(r.data)?.pages.orEmpty()
            onPages(pages.map { it.imageUri })
        }
    }
    return {
        val options = GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
            .build()
        GmsDocumentScanning.getClient(options).getStartScanIntent(context as Activity)
            .addOnSuccessListener { launcher.launch(IntentSenderRequest.Builder(it).build()) }
            .addOnFailureListener {
                Toast.makeText(context, "Scanner not available: ${it.message}", Toast.LENGTH_LONG).show()
            }
    }
}

@Composable
fun rememberPhotoPicker(onPages: (List<android.net.Uri>) -> Unit): () -> Unit {
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        if (uris.isNotEmpty()) onPages(uris.sortedBy { it.lastPathSegment })
    }
    return { launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
}

// ------------------------------------------------------------------ Library

@Composable
fun LibraryScreen(vm: BookViewModel) {
    val books by vm.books.collectAsStateWithLifecycle()
    var askTitle by remember { mutableStateOf<String?>(null) } // "scan" or "import"
    // Saved so the new book survives the activity being recreated while the scanner is open.
    var pendingId by rememberSaveable { mutableStateOf<String?>(null) }
    val onPages: (List<android.net.Uri>, Boolean) -> Unit = { uris, raw ->
        pendingId?.let { vm.book(it) }?.let { b -> vm.addPages(b, uris, raw); vm.go(Screen.Pages(b.id)) }
    }
    val scan = rememberScanner { onPages(it, false) }
    val pick = rememberPhotoPicker { onPages(it, true) }

    Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 20.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Bookscan", fontSize = 28.sp, fontWeight = FontWeight.Bold, color = Ink, modifier = Modifier.weight(1f))
            TextButton({ vm.go(Screen.Board(null)) }) { Text("♞ Chess board") }
            IconButton({ vm.go(Screen.Settings) }) { Icon(Icons.Default.Settings, "Settings", tint = Ink) }
        }
        Text("Photograph a book page by page. Get a searchable PDF, editable text and every picture.",
            color = Muted, fontSize = 15.sp, modifier = Modifier.padding(top = 6.dp, bottom = 20.dp))
        UpdateBanner(vm)
        if (books.isNotEmpty()) Text("YOUR BOOKS", color = Muted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.sp)
        LazyColumn(Modifier.weight(1f).padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            items(books, key = { it.id }) { b -> BookCard(b) { vm.go(if (b.isDigitized()) Screen.Result(b.id) else Screen.Pages(b.id)) } }
        }
        Button(onClick = { askTitle = "scan" }, Modifier.fillMaxWidth().height(56.dp), shape = RoundedCornerShape(16.dp)) {
            Icon(Icons.Default.PhotoCamera, null); Spacer(Modifier.width(10.dp)); Text("Scan a new book", fontSize = 17.sp)
        }
        OutlinedButton(onClick = { askTitle = "import" }, Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 16.dp).height(48.dp),
            shape = RoundedCornerShape(16.dp)) {
            Icon(Icons.Default.PhotoLibrary, null, tint = Ink); Spacer(Modifier.width(8.dp)); Text("Import camera photos", color = Ink)
        }
    }
    askTitle?.let { mode ->
        TitleDialog("New book", "") { title ->
            askTitle = null
            if (title != null) {
                pendingId = vm.newBook(title).id
                if (mode == "scan") scan() else pick()
            }
        }
    }
}

@Composable
fun BookCard(b: Book, onClick: () -> Unit) {
    val n = remember(b) { b.pages().size }
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(CardBg)
        .border(1.dp, Line, RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(56.dp, 74.dp).clip(RoundedCornerShape(4.dp)).background(LocalPalette.current.chip)) {
            b.pages().firstOrNull()?.let { Thumb(it, Modifier.fillMaxSize(), scale = ContentScale.Crop) }
        }
        Column(Modifier.padding(start = 14.dp).weight(1f)) {
            Text(b.title, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            Text("$n pages · " + if (b.isDigitized()) "Ready to read" else "Not digitized yet", color = Muted, fontSize = 13.sp)
        }
    }
}

@Composable
fun Thumb(file: File, modifier: Modifier = Modifier, maxSide: Int = 300, scale: ContentScale = ContentScale.Fit) {
    val img by produceState<ImageBitmap?>(null, file, file.lastModified()) {
        value = withContext(Dispatchers.IO) {
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, o)
            var s = 1
            while (maxOf(o.outWidth, o.outHeight) / (s * 2) >= maxSide) s *= 2
            BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = s })?.asImageBitmap()
        }
    }
    img?.let { Image(it, null, modifier, contentScale = scale) }
}

@Composable
fun TitleDialog(heading: String, initial: String, onDone: (String?) -> Unit) {
    var text by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = { onDone(null) },
        title = { Text(heading) },
        text = { OutlinedTextField(text, { text = it }, label = { Text("Title") }, singleLine = true) },
        confirmButton = { TextButton({ onDone(text) }) { Text("OK") } },
        dismissButton = { TextButton({ onDone(null) }) { Text("Cancel") } },
    )
}

// ------------------------------------------------------------------ Pages

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PagesScreen(vm: BookViewModel, initial: Book) {
    val rev by vm.revision.collectAsStateWithLifecycle()
    val book = remember(rev) { vm.book(initial.id) ?: initial }
    val pages = remember(rev) { book.pages() }
    var selected by remember { mutableStateOf<Int?>(null) }
    var rename by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var sheetDialog by remember { mutableStateOf(false) }
    val scan = rememberScanner { vm.addPages(book, it) }
    val pick = rememberPhotoPicker { vm.addPages(book, it, raw = true) }
    // Saved so it survives the activity being recreated while the scanner is open.
    var rescanIndex by rememberSaveable { mutableStateOf<Int?>(null) }
    val rescan = rememberScanner { uris -> rescanIndex?.let { vm.replacePage(book, it, uris) }; rescanIndex = null }

    Column(Modifier.fillMaxSize().systemBarsPadding()) {
        TopAppBar(
            title = { Text(book.title, fontWeight = FontWeight.Bold, modifier = Modifier.clickable { rename = true }) },
            navigationIcon = { IconButton({ vm.go(Screen.Library) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            actions = {
                IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "More options") }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text("Rename") }, { menu = false; rename = true })
                    DropdownMenuItem({ Text("Add photos from gallery") }, { menu = false; pick() })
                    DropdownMenuItem({ Text("Reference sheet at the end…") }, { menu = false; sheetDialog = true })
                    if (book.isDigitized()) DropdownMenuItem({ Text("Open digital book") }, { menu = false; vm.go(Screen.Result(book.id)) })
                    DropdownMenuItem({ Text("Delete book") }, { menu = false; vm.deleteBook(book) })
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Paper),
        )
        Text("${pages.size} pages · tap a page to rescan, move or remove it", color = Muted, fontSize = 14.sp,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
        LazyVerticalGrid(GridCells.Fixed(4), Modifier.weight(1f).padding(horizontal = 20.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            itemsIndexed(pages, key = { _, f -> f.name + f.lastModified() }) { i, f ->
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.clickable { selected = i }) {
                    Box(Modifier.fillMaxWidth().aspectRatio(0.75f).clip(RoundedCornerShape(6.dp)).background(CardBg)
                        .border(if (selected == i) BorderStroke(2.dp, Accent) else BorderStroke(1.dp, Line), RoundedCornerShape(6.dp))) {
                        Thumb(f, Modifier.fillMaxSize())
                    }
                    Text(if (i >= pages.size - book.sheet) "${i + 1} · sheet" else "${i + 1}", fontSize = 12.sp,
                        color = if (i >= pages.size - book.sheet) Accent else Muted, modifier = Modifier.padding(top = 4.dp))
                }
            }
        }
        Column(Modifier.fillMaxWidth().background(CardBg).padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                LanguagePicker(book.language) { vm.rename(book, book.title, it) }
                FilterChip(book.isChess, { vm.setChess(book, !book.isChess) }, { Text("Chess book") })
            }
            Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(scan, Modifier.height(56.dp), shape = RoundedCornerShape(16.dp)) {
                    Icon(Icons.Default.Add, null, tint = Ink); Text("Add pages", color = Ink)
                }
                Button({ vm.digitize(book) }, Modifier.weight(1f).height(56.dp), enabled = pages.isNotEmpty(),
                    shape = RoundedCornerShape(16.dp)) { Text("Digitize book", fontSize = 17.sp) }
            }
        }
    }
    selected?.let { i ->
        AlertDialog(
            onDismissRequest = { selected = null },
            title = { Text("Page ${i + 1}") },
            text = { Thumb(pages[i], Modifier.fillMaxWidth().heightIn(max = 520.dp), maxSide = 1600) },
            confirmButton = {
                Row {
                    if (i > 0) TextButton({ vm.movePage(book, i, i - 1); selected = i - 1 }) { Text("Move earlier") }
                    if (i < pages.size - 1) TextButton({ vm.movePage(book, i, i + 1); selected = i + 1 }) { Text("Move later") }
                }
            },
            dismissButton = {
                Row {
                    TextButton({ vm.deletePage(book, i); selected = null }) { Text("Remove", color = Accent) }
                    TextButton({ rescanIndex = i; selected = null; rescan() }) { Text("Rescan") }
                }
            },
        )
    }
    if (rename) TitleDialog("Rename book", book.title) { t -> rename = false; if (t != null) vm.rename(book, t, book.language) }
    if (sheetDialog) {
        var n by remember { mutableStateOf(book.sheet) }
        AlertDialog(
            onDismissRequest = { sheetDialog = false },
            title = { Text("Reference sheet") },
            text = {
                Column {
                    Text("If the last pages are really a separate sheet (like a quick reference card), " +
                        "they get a PDF of their own and are left out of the book's PDF.", color = Muted, fontSize = 14.sp)
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 14.dp)) {
                        OutlinedButton({ if (n > 0) n-- }) { Text("−") }
                        Text(if (n == 0) "No sheet" else "Last $n pages", Modifier.weight(1f), textAlign = TextAlign.Center, fontSize = 16.sp)
                        OutlinedButton({ if (n < 8) n++ }) { Text("+") }
                    }
                }
            },
            confirmButton = { TextButton({ vm.setSheet(book, n); sheetDialog = false }) { Text("Save") } },
            dismissButton = { TextButton({ sheetDialog = false }) { Text("Cancel") } },
        )
    }
}

@Composable
fun LanguagePicker(current: String, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton({ open = true }, shape = RoundedCornerShape(10.dp)) {
            Text("Language: " + (LANGUAGES.firstOrNull { it.first == current }?.second ?: current), color = Ink)
        }
        DropdownMenu(open, { open = false }) {
            LANGUAGES.forEach { (code, name) -> DropdownMenuItem({ Text(name) }, { open = false; onPick(code) }) }
        }
    }
}

// ------------------------------------------------------------------ Digitizing

@Composable
fun DigitizeScreen(vm: BookViewModel) {
    val p by vm.progress.collectAsStateWithLifecycle()
    val settings by vm.settings.collectAsStateWithLifecycle()
    val pr = p
    val view = LocalView.current
    DisposableEffect(Unit) { view.keepScreenOn = true; onDispose { view.keepScreenOn = false } }
    Column(Modifier.fillMaxSize().systemBarsPadding().padding(20.dp)) {
        Text("Digitizing your book", fontSize = 24.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 20.dp))
        Text(pr?.message ?: "", color = Muted, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp, bottom = 24.dp))
        val fraction = if (pr == null || pr.total == 0) 0f else if (pr.stage >= 2) 1f else pr.page.toFloat() / pr.total
        LinearProgressIndicator(progress = { fraction }, Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
            color = Accent, trackColor = LocalPalette.current.chip)
        Spacer(Modifier.height(28.dp))
        if (settings.useServer) Step("Uploading pages to your server", done = (pr?.stage ?: 0) >= 1, active = (pr?.stage ?: 0) == 0)
        else Step("Pages cleaned and straightened", done = true, active = false)
        Step("Reading text, pictures and tables", done = (pr?.stage ?: 0) >= 2, active = (pr?.stage ?: 0) == 1 || (!settings.useServer && (pr?.stage ?: 0) == 0))
        Step("Building PDF, EPUB and HTML", done = false, active = (pr?.stage ?: 0) >= 2)
        Spacer(Modifier.weight(1f))
        Text(if (settings.useServer) "Your server does the reading. Keep the app open while pages upload; after that you can close it and come back."
             else "Everything runs on your phone. Keep the app open until it finishes. The screen stays on.",
            color = Muted, fontSize = 13.sp, modifier = Modifier.fillMaxWidth())
    }
}

@Composable
fun Step(text: String, done: Boolean, active: Boolean) {
    Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        when {
            done -> Icon(Icons.Default.CheckCircle, null, tint = LocalPalette.current.success)
            active -> CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.5.dp, color = Accent)
            else -> Icon(Icons.Default.RadioButtonUnchecked, null, tint = LocalPalette.current.idle)
        }
        Text(text, Modifier.padding(start = 12.dp), fontSize = 15.sp,
            fontWeight = if (active && !done) FontWeight.SemiBold else FontWeight.Normal,
            color = if (done || active) Ink else Muted)
    }
}

// ------------------------------------------------------------------ Result

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ResultScreen(vm: BookViewModel, book: Book) {
    val context = LocalContext.current
    var tab by remember { mutableIntStateOf(0) }
    val out = book.outDir
    val files = remember(book) { out.listFiles()?.toList().orEmpty() }
    fun find(ext: String) = files.firstOrNull { it.name.endsWith(ext) && !it.name.startsWith("page_") && !it.name.startsWith("book.")
        && !it.name.endsWith("(reference sheet).pdf") }
    val sheetPdf = files.firstOrNull { it.name.endsWith("(reference sheet).pdf") }
    var showVersions by remember { mutableStateOf(false) }
    if (showVersions) VersionsDialog(book) { showVersions = false }

    Column(Modifier.fillMaxSize().systemBarsPadding()) {
        TopAppBar(
            title = { Text(book.title, fontWeight = FontWeight.Bold) },
            navigationIcon = { IconButton({ vm.go(Screen.Library) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            actions = { TextButton({ vm.go(Screen.Pages(book.id)) }) { Text("Edit pages") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Paper),
        )
        TabRow(tab, Modifier.padding(horizontal = 20.dp).clip(RoundedCornerShape(12.dp)), containerColor = LocalPalette.current.chip) {
            Tab(tab == 0, { tab = 0 }, text = { Text("Text") })
            Tab(tab == 1, { tab = 1 }, text = { Text("Original pages") })
        }
        Box(Modifier.weight(1f).padding(20.dp).clip(RoundedCornerShape(14.dp)).background(CardBg).border(1.dp, Line, RoundedCornerShape(14.dp))) {
            if (tab == 0) {
                val html = File(out, "book.html")
                val p = LocalPalette.current
                val css = "body{background:#%06X;color:#%06X}a{color:#%06X}".format(
                    p.card.toArgb() and 0xFFFFFF, p.ink.toArgb() and 0xFFFFFF, p.accent.toArgb() and 0xFFFFFF)
                AndroidView(factory = { ctx ->
                    WebView(ctx).apply {
                        settings.allowFileAccess = true
                        setBackgroundColor(p.card.toArgb())
                        webViewClient = object : WebViewClient() {
                            override fun onPageFinished(view: WebView, url: String?) {
                                view.evaluateJavascript("var s=document.createElement('style');s.textContent='$css';document.head.appendChild(s);", null)
                            }
                        }
                        loadUrl("file://" + html.path)
                    }
                }, modifier = Modifier.fillMaxSize())
            } else {
                val pages = remember(book) { book.pages() }
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(pages) { Thumb(it, Modifier.fillMaxWidth().wrapContentHeight(), maxSide = 1400) }
                }
            }
        }
        Column(Modifier.fillMaxWidth().background(CardBg).padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Export", fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                TextButton({ saveAllToDownloads(context, book, listOfNotNull(find(".pdf"), find(".epub"), find(".zip"), sheetPdf)) }) {
                    Text("Save all to Downloads")
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ExportButton("PDF", "searchable", Modifier.weight(1f)) { find(".pdf")?.let { share(context, it) } }
                ExportButton("EPUB", "e-reader", Modifier.weight(1f)) { find(".epub")?.let { share(context, it) } }
                ExportButton("HTML", "+ images", Modifier.weight(1f)) { find(".zip")?.let { share(context, it) } }
            }
            if (book.lesson.exists()) Button({ vm.go(Screen.Board(book.id)) }, Modifier.fillMaxWidth().padding(top = 10.dp).height(52.dp),
                shape = RoundedCornerShape(14.dp)) { Text("Study on a board", fontSize = 16.sp) }
            if (sheetPdf != null) TextButton({ share(context, sheetPdf) }, Modifier.fillMaxWidth()) {
                Text("Share the reference sheet (PDF)")
            }
            if (Versions.hasMaster(book)) TextButton({ showVersions = true }, Modifier.fillMaxWidth()) {
                Text("Make another version (text only, tables…)")
            }
        }
    }
}

/** Other versions of the book (text only, tables as text or pictures), made without rescanning. */
@Composable
fun VersionsDialog(book: Book, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var images by remember { mutableStateOf(true) }
    var tables by remember { mutableStateOf("both") }
    var formats by remember { mutableStateOf(setOf("epub", "html")) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var made by remember { mutableStateOf(Versions.list(book)) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("Make another version") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Made from the saved book, no rescanning.", color = Muted, fontSize = 13.sp)
                Text("Pictures", fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(images, { images = true }, { Text("Keep") })
                    FilterChip(!images, { images = false }, { Text("Text only") })
                }
                Text("Tables", fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for ((k, label) in listOf("table" to "As text", "image" to "Pictures", "both" to "Both"))
                        FilterChip(tables == k, { tables = k }, { Text(label) })
                }
                Text("Files", fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for ((k, label) in listOf("epub" to "EPUB", "html" to "HTML", "md" to "Markdown"))
                        FilterChip(k in formats, { formats = if (k in formats) formats - k else formats + k }, { Text(label) })
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 13.sp) }
                for (v in made) {
                    HorizontalDivider(Modifier.padding(vertical = 4.dp), color = Line)
                    Text(v.name.replaceFirstChar { it.uppercase() }, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (f in v.files) OutlinedButton({ share(context, f) }, shape = RoundedCornerShape(10.dp)) {
                            Text(when (f.extension) { "epub" -> "EPUB"; "zip" -> "HTML"; else -> "Markdown" }, color = Ink)
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button({
                busy = true; error = null
                scope.launch {
                    runCatching { withContext(Dispatchers.IO) { Versions.make(book, VersionOptions(images, tables, formats)) } }
                        .onFailure { error = "Could not make this version: ${it.message}" }
                    made = Versions.list(book); busy = false
                }
            }, enabled = !busy && formats.isNotEmpty()) { Text(if (busy) "Making…" else "Make version") }
        },
        dismissButton = { TextButton(onClose, enabled = !busy) { Text("Close") } },
    )
}

@Composable
fun ExportButton(title: String, sub: String, modifier: Modifier, onClick: () -> Unit) {
    OutlinedButton(onClick, modifier.height(64.dp), shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(4.dp)) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(title, fontWeight = FontWeight.SemiBold, color = Ink)
            Text(sub, fontSize = 11.sp, color = Muted)
        }
    }
}

private fun mimeOf(f: File) = when (f.extension.lowercase()) {
    "pdf" -> "application/pdf"; "epub" -> "application/epub+zip"; "zip" -> "application/zip"; "md" -> "text/markdown"; else -> "*/*"
}

fun share(context: Context, file: File) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = mimeOf(file); putExtra(Intent.EXTRA_STREAM, uri); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(send, "Share ${file.name}"))
}

fun saveAllToDownloads(context: Context, book: Book, files: List<File>) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        Toast.makeText(context, "Use the share buttons on this Android version", Toast.LENGTH_LONG).show(); return
    }
    for (f in files) {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, f.name)
            put(MediaStore.Downloads.MIME_TYPE, mimeOf(f))
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Bookscan")
        }
        val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: continue
        context.contentResolver.openOutputStream(uri)?.use { o -> f.inputStream().use { it.copyTo(o) } }
    }
    Toast.makeText(context, "Saved to Downloads/Bookscan", Toast.LENGTH_LONG).show()
}

// ------------------------------------------------------------------ Settings

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(vm: BookViewModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val saved by vm.settings.collectAsStateWithLifecycle()
    var url by remember(saved) { mutableStateOf(saved.serverUrl) }
    var token by remember(saved) { mutableStateOf(saved.token) }
    var away by remember(saved) { mutableStateOf(saved.awayUrl) }
    var testResult by remember { mutableStateOf<String?>(null) }
    var testing by remember { mutableStateOf(false) }

    fun scanPairingCode() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(context, options).startScan()
            .addOnSuccessListener { code ->
                if (!vm.pair(code.rawValue ?: "")) Toast.makeText(context, "That is not a Bookscan pairing code", Toast.LENGTH_LONG).show()
                else Toast.makeText(context, "Paired with your server", Toast.LENGTH_SHORT).show()
            }
            .addOnFailureListener { Toast.makeText(context, "Scanner not available: ${it.message}", Toast.LENGTH_LONG).show() }
    }

    Column(Modifier.fillMaxSize().systemBarsPadding()) {
        TopAppBar(
            title = { Text("Settings", fontWeight = FontWeight.Bold) },
            navigationIcon = { IconButton({ vm.go(Screen.Library) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Paper, titleContentColor = Ink, navigationIconContentColor = Ink),
        )
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            SectionLabel("Appearance")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("system" to "Like the phone", "light" to "Light", "dark" to "Dark").forEach { (key, label) ->
                    FilterChip(saved.theme == key, { vm.saveSettings(saved.copy(theme = key)) }, { Text(label) })
                }
            }

            SectionLabel("Where to process books")
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(CardBg).border(1.dp, Line, RoundedCornerShape(14.dp))) {
                ChoiceRow("On this phone", "Works anywhere, no setup. Slower for big books.", saved.processing == "phone") {
                    vm.saveSettings(saved.copy(processing = "phone", reader = "ocr"))
                }
                HorizontalDivider(color = Line)
                ChoiceRow("On my server", "Your computer or NAS does the work. Faster, and rebuilds tables.", saved.processing == "server") {
                    vm.saveSettings(saved.copy(processing = "server"))
                }
            }

            if (saved.processing == "server") {
                Button(::scanPairingCode, Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(14.dp)) {
                    Icon(Icons.Default.QrCodeScanner, null); Spacer(Modifier.width(8.dp)); Text("Scan pairing code")
                }
                Text("Or type them in. Both are shown when the server starts.", color = Muted, fontSize = 13.sp)
                OutlinedTextField(url, { url = it }, Modifier.fillMaxWidth(), label = { Text("Server address") },
                    placeholder = { Text("http://192.168.1.50:8765") }, singleLine = true)
                OutlinedTextField(token, { token = it }, Modifier.fillMaxWidth(), label = { Text("Token") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation())
                OutlinedTextField(away, { away = it }, Modifier.fillMaxWidth(), label = { Text("Away address (optional)") },
                    placeholder = { Text("http://100.x.y.z:18765") }, singleLine = true,
                    supportingText = { Text("Used when the home address can't be reached, e.g. your NAS's Tailscale address. Same port.") })
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton({
                        val s = saved.copy(serverUrl = url, token = token, awayUrl = away)
                        vm.saveSettings(s)
                        testing = true; testResult = null
                        scope.launch { testResult = vm.testServer(Settings.load(context)); testing = false }
                    }, Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(14.dp)) {
                        Text(if (testing) "Testing…" else "Save and test", color = Ink)
                    }
                }
                testResult?.let {
                    Text(it, fontSize = 14.sp, color = if (it.startsWith("Connected")) LocalPalette.current.success else Accent)
                }
                Text("The phone must reach the server: same Wi-Fi at home, or a VPN such as Tailscale when you are away.",
                    color = Muted, fontSize = 13.sp)
            }
            SectionLabel("Reading the words")
            if (saved.processing != "server") Text("Claude reads pages on your server. Choosing Claude switches processing to \"On my server\".",
                color = Muted, fontSize = 13.sp)
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(CardBg).border(1.dp, Line, RoundedCornerShape(14.dp))) {
                ChoiceRow("Free OCR", "No cost. Expect some misread words on photos.", saved.reader == "ocr") {
                    vm.saveSettings(saved.copy(reader = "ocr"))
                }
                HorizontalDivider(color = Line)
                ChoiceRow("My Claude plan", "Claude reads each page with your Pro, Max or Ultra plan, no API key. " +
                    "Runs Claude Code on the server: put your token from `claude setup-token` in CLAUDE_CODE_OAUTH_TOKEN.",
                    saved.reader == "claude-code") {
                    vm.saveSettings(saved.copy(reader = "claude-code", processing = "server"))
                }
                HorizontalDivider(color = Line)
                ChoiceRow("Claude with an API key", "Same reading, billed per page to the server's ANTHROPIC_API_KEY.", saved.reader == "claude") {
                    vm.saveSettings(saved.copy(reader = "claude", processing = "server"))
                }
            }
            if (saved.reader != "ocr" && saved.processing == "server") {
                var claudeMsg by remember(saved.reader) { mutableStateOf<String?>(null) }
                var checking by remember { mutableStateOf(false) }
                OutlinedButton({
                    checking = true; claudeMsg = null
                    scope.launch { claudeMsg = vm.checkServerClaude(saved); checking = false }
                }, Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(14.dp), enabled = !checking) {
                    Text(if (checking) "Checking… (up to a minute)" else "Check Claude on the server", color = Ink)
                }
                claudeMsg?.let {
                    Text(it, fontSize = 14.sp, color = if (it.startsWith("✓")) LocalPalette.current.success else Accent)
                }
            }
            SectionLabel("App updates")
            UpdateSection(vm)
            Spacer(Modifier.height(16.dp))
        }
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

@Composable
fun UpdateSection(vm: BookViewModel) {
    val state by vm.update.collectAsStateWithLifecycle()
    val s = state
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(CardBg).border(1.dp, Line, RoundedCornerShape(14.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Bookscan ${Updater.currentVersion}", fontWeight = FontWeight.SemiBold, color = Ink)
        Text(when (s) {
            Updater.State.Idle -> "Checks GitHub for a new version each time the app opens."
            Updater.State.Checking -> "Checking for updates…"
            Updater.State.UpToDate -> "You have the latest version."
            is Updater.State.Available -> "Version ${s.release.versionName} is available."
            is Updater.State.Downloading -> "Downloading version ${s.release.versionName}… ${s.percent}%"
            Updater.State.Installing -> "Installing…"
            is Updater.State.Failed -> s.message
        }, fontSize = 13.sp, color = if (s is Updater.State.Failed) Accent else Muted)
        when (s) {
            is Updater.State.Available -> Button({ vm.installUpdate(s.release) }, Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(14.dp)) { Text("Update now") }
            Updater.State.Checking, is Updater.State.Downloading, Updater.State.Installing -> {}
            else -> OutlinedButton(vm::checkForUpdate, Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(14.dp)) {
                Text("Check for updates", color = Ink)
            }
        }
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(text.uppercase(), color = Muted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.sp,
        modifier = Modifier.padding(top = 10.dp))
}

@Composable
private fun ChoiceRow(title: String, sub: String, selected: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected, onClick)
        Column(Modifier.padding(start = 8.dp)) {
            Text(title, fontWeight = FontWeight.SemiBold, color = Ink)
            Text(sub, fontSize = 13.sp, color = Muted)
        }
    }
}
