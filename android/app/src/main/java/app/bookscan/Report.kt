package app.bookscan

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject

/** The server's digitizing report (report.json, made by desktop/bookscan/report.py). */
class Report(val made: String, val summary: String, val readNow: String, val issuePages: Int, val groups: List<Group>) {
    class Group(val problem: Boolean, val title: String, val hint: String, val pages: String, val details: List<String>)

    companion object {
        fun load(book: Book): Report? = runCatching {
            val j = JSONObject(book.report.readText())
            val some = j.getJSONArray("kept").length() > 0  // all pages read: no point listing them
            Report(j.optString("made"), j.getString("summary"), if (some) j.optString("read_pages") else "", j.getInt("issue_pages"),
                j.getJSONArray("groups").objects().map { g ->
                    val d = g.getJSONArray("details")
                    Group(g.getString("level") == "problem", g.getString("title"), g.optString("hint"), g.getString("pages"),
                        (0 until d.length()).map { d.getString(it) })
                })
        }.getOrNull()

        private fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }
    }
}

@Composable
fun ReportDialog(report: Report, onClose: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Digitizing report") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(report.made + " · " + report.summary + "." + if (report.readNow.isEmpty()) "" else " Read now: ${report.readNow}.",
                    color = Muted, fontSize = 13.sp)
                if (report.groups.isEmpty()) Text("Everything worked: no problems on any page.")
                for ((problem, head) in listOf(true to "Problems", false to "Worth a look")) {
                    val groups = report.groups.filter { it.problem == problem }
                    if (groups.isNotEmpty()) Text(head, fontWeight = FontWeight.SemiBold, color = if (problem) Accent else Ink)
                    for (g in groups) Column {
                        Text((if (g.pages.any { it == ',' || it == '–' }) "Pages " else "Page ") + g.pages, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Text(g.title + ".", fontSize = 14.sp)
                        if (g.hint.isNotEmpty()) Text(g.hint, color = Muted, fontSize = 13.sp)
                        for (d in g.details.take(5)) Text(d, color = Muted, fontSize = 12.sp)
                        if (g.details.size > 5) Text("and ${g.details.size - 5} more", color = Muted, fontSize = 12.sp)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClose) { Text("Close") } },
    )
}
