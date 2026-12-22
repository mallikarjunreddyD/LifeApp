package com.myjournal.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment

internal class HistoryPage<T>(records: List<T>, requested: Int, size: Int) {
    val last = (records.size - 1).coerceAtLeast(0) / size
    val index = requested.coerceIn(0, last)
    val items = records.subList(index * size, minOf(records.size, (index + 1) * size))
}

@Composable
internal fun HistoryPager(page: HistoryPage<*>, change: (Int) -> Unit) {
    if (page.last == 0) return
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(enabled = page.index > 0, onClick = { change(page.index - 1) }) { Text("Previous") }
        Text("Page ${page.index + 1} of ${page.last + 1}")
        TextButton(enabled = page.index < page.last, onClick = { change(page.index + 1) }) { Text("Next") }
    }
}
