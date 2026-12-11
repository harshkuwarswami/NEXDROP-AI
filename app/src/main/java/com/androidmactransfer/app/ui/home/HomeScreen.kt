package com.androidmactransfer.app.ui.home

import androidx.compose.runtime.Composable
import com.androidmactransfer.app.ui.discovery.DiscoveryScreen
import com.androidmactransfer.app.ui.discovery.DiscoveryViewModel

@Composable
fun HomeScreen(
    viewModel: DiscoveryViewModel,
    onNavigateToHistory: () -> Unit,
    onNavigateToSettings: () -> Unit
) {
    DiscoveryScreen(
        viewModel = viewModel,
        onNavigateToHistory = onNavigateToHistory,
        onNavigateToSettings = onNavigateToSettings
    )
}
