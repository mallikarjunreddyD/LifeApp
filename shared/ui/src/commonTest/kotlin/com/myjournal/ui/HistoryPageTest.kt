package com.myjournal.ui

import kotlin.test.Test
import kotlin.test.assertEquals

class HistoryPageTest {
    @Test
    fun pagesCoverEveryRecordOnceAndShrinkAfterDeletion() {
        val sessions = (11 downTo 1).toList()
        val pages = (0..2).map { HistoryPage(sessions, it, 5) }
        assertEquals(sessions, pages.flatMap { it.items })
        assertEquals(listOf(1), pages.last().items)
        val afterDeletion = HistoryPage(sessions.dropLast(1), 2, 5)
        assertEquals(1, afterDeletion.index)
        assertEquals(listOf(6, 5, 4, 3, 2), afterDeletion.items)
        assertEquals(emptyList(), HistoryPage(emptyList<Int>(), 2, 5).items)
    }
}
