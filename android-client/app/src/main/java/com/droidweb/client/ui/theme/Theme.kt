package com.droidweb.client.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val scheme = darkColorScheme(
    primary = Color(0xFF00897B),
    onPrimary = Color.White,
    primaryContainer = Color(0xFF004D40),
    secondary = Color(0xFF448AFF),
    background = Color(0xFF0A0E1A),
    surface = Color(0xFF141A30),
    onSurface = Color(0xFFEEF1FF),
    onBackground = Color(0xFFEEF1FF),
)

@Composable
fun DroidWebTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = scheme, content = content)
}
