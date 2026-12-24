package com.notivelo.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.Ic
import com.notivelo.app.look.NotiveloTheme
import com.notivelo.app.look.ThemeMode
import com.notivelo.app.ui.pages.MenuCardBox
import com.notivelo.app.ui.pages.MenuItem
import org.junit.Rule
import org.junit.Test

/** A row menu's card in less room than its rows need (a phone in landscape or split screen): the rows scroll, the title stays. */
class MenuScrollTest {
    @get:Rule
    val compose = createComposeRule()

    private fun menu(maxHeight: Dp) {
        compose.setContent {
            NotiveloTheme(ThemeMode.Light) {
                MenuCardBox("Weekly sync", phone = true, maxHeight = maxHeight) {
                    for (i in 1..13) MenuItem("Row $i", Ic.pen, "row-$i") {}
                }
            }
        }
    }

    @Test
    fun aMenuTallerThanItsRoomScrollsToItsLastRow() {
        menu(240.dp)
        compose.onNodeWithTag("row-1").assertIsDisplayed()
        compose.onNodeWithTag("row-13").assertIsNotDisplayed()
        compose.onNodeWithTag("row-13").performScrollTo()
        compose.onNodeWithTag("row-13").assertIsDisplayed()
        compose.onNodeWithText("Weekly sync").assertIsDisplayed()
    }

    @Test
    fun aMenuWithNoLimitShowsItsFirstRowAndTitle() {
        menu(Dp.Unspecified)
        compose.onNodeWithText("Weekly sync").assertIsDisplayed()
        compose.onNodeWithTag("row-1").assertIsDisplayed()
    }
}
