package com.droidweb.client.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val DarkScheme = darkColorScheme(
    primary = Color(0xFF00897B),
    onPrimary = Color.White,
    primaryContainer = Color(0xFF004D40),
    secondary = Color(0xFF448AFF),
    background = Color(0xFF0A0E1A),
    surface = Color(0xFF141A30),
    onSurface = Color(0xFFEEF1FF),
    onBackground = Color(0xFFEEF1FF),
)

private val LightScheme = lightColorScheme(
    primary = Color(0xFF00695C),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFA7F0E4),
    secondary = Color(0xFF1565C0),
    background = Color(0xFFF4F6FB),
    surface = Color.White,
    onSurface = Color(0xFF101528),
    onBackground = Color(0xFF101528),
)

@Composable
fun DroidWebTheme(content: @Composable () -> Unit) {
    // S'adapte au thème système (clair/sombre) : plus de "noir sur noir"
    val scheme = if (isSystemInDarkTheme()) DarkScheme else LightScheme
    MaterialTheme(colorScheme = scheme, content = content)
}
