package com.notivelo.app.look

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.notivelo.app.ui.SignInScreen
import com.notivelo.app.ui.auth.AuthState
import com.notivelo.app.ui.auth.CheckEmailScreen
import com.notivelo.app.ui.auth.NoAuthActions
import org.junit.Rule
import org.junit.Test

/** Create account and Check your email on a phone (no reference states: collect-shots.py leaves them out of the pairs). */
class AuthShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    @Test fun register() = paparazzi.snapshot("auth-register") {
        NotiveloTheme(ThemeMode.Light) {
            CompositionLocalProvider(LocalPhone provides true) {
                SignInScreen("https://app.notiveloapp.com", busy = false, error = null, onSignIn = { _, _, _ -> }, startRegistering = true, allowServerChange = false)
            }
        }
    }

    @Test fun check_email() = paparazzi.snapshot("auth-check-email") {
        NotiveloTheme(ThemeMode.Light) {
            CompositionLocalProvider(LocalPhone provides true) {
                CheckEmailScreen("new@example.com", AuthState(info = "We sent a new link to new@example.com. Older links no longer work.", cooldown = 42), NoAuthActions, {}, Modifier)
            }
        }
    }
}
