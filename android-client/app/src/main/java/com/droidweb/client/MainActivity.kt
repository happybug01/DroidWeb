package com.droidweb.client

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.droidweb.client.ui.theme.DroidWebTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            DroidWebTheme {
                App()
            }
        }
    }
}

sealed class Screen {
    object Connect : Screen()
    data class Player(val url: String) : Screen()
    object Bench : Screen()
}

@Composable
fun App() {
    var screen by remember { mutableStateOf<Screen>(Screen.Connect) }
    when (val s = screen) {
        is Screen.Connect -> ConnectScreen(
            onConnect = { url -> screen = Screen.Player(url) },
            onBench = { screen = Screen.Bench }
        )
        is Screen.Player -> PlayerScreen(url = s.url, onExit = { screen = Screen.Connect })
        is Screen.Bench -> BenchScreen(onBack = { screen = Screen.Connect })
    }
}
