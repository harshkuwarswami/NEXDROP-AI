import 'package:flutter/material.dart';
import '../../core/config/app_config.dart';
import '../theme/app_theme.dart';

class AdaptiveScaffold extends StatelessWidget {
  final int currentIndex;
  final ValueChanged<int> onIndexChanged;
  final List<Widget> children;

  const AdaptiveScaffold({
    super.key,
    required this.currentIndex,
    required this.onIndexChanged,
    required this.children,
  });

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.of(context).size.width;
    final isDesktop = width >= 1000;
    final isTablet = width >= 650 && width < 1000;
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final navItems = [
      const _NavItem(icon: Icons.home_rounded, label: 'Home'),
      const _NavItem(icon: Icons.arrow_upward_rounded, label: 'Send'),
      const _NavItem(icon: Icons.arrow_downward_rounded, label: 'Receive'),
      const _NavItem(icon: Icons.devices_rounded, label: 'Devices'),
      const _NavItem(icon: Icons.history_rounded, label: 'History'),
      const _NavItem(icon: Icons.download_rounded, label: 'Export'),
      const _NavItem(icon: Icons.person_rounded, label: 'Profile'),
      const _NavItem(icon: Icons.settings_rounded, label: 'Settings'),
    ];

    if (isDesktop) {
      // Desktop Sidebar
      return Scaffold(
        body: Row(
          children: [
            Container(
              width: 250,
              decoration: BoxDecoration(
                color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
                border: Border(
                  right: BorderSide(
                    color: isDark ? AppColors.darkBorder : AppColors.lightBorder,
                  ),
                ),
              ),
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
                    child: Row(
                      children: [
                        Image.asset(
                          'assets/nexdrop-logo.png',
                          width: 32,
                          height: 32,
                          errorBuilder: (_, __, ___) => Container(
                            width: 32,
                            height: 32,
                            decoration: BoxDecoration(
                              color: AppColors.primary,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: const Icon(Icons.bolt_rounded, color: Colors.white, size: 20),
                          ),
                        ),
                        const SizedBox(width: 10),
                        const Text(
                          AppConfig.appName,
                          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, letterSpacing: -0.5),
                        ),
                      ],
                    ),
                  ),
                  const Divider(height: 1),
                  Expanded(
                    child: ListView.builder(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                      itemCount: navItems.length,
                      itemBuilder: (context, i) {
                        final item = navItems[i];
                        final isSelected = currentIndex == i;
                        return InkWell(
                          onTap: () => onIndexChanged(i),
                          borderRadius: BorderRadius.circular(10),
                          child: Container(
                            margin: const EdgeInsets.only(bottom: 4),
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                            decoration: BoxDecoration(
                              color: isSelected
                                  ? AppColors.primary.withValues(alpha: 0.12)
                                  : Colors.transparent,
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  item.icon,
                                  color: isSelected
                                      ? AppColors.primary
                                      : (isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary),
                                  size: 20,
                                ),
                                const SizedBox(width: 12),
                                Text(
                                  item.label,
                                  style: TextStyle(
                                    fontSize: 14,
                                    fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
                                    color: isSelected
                                        ? AppColors.primary
                                        : (isDark ? Colors.white : Colors.black87),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
            Expanded(child: IndexedStack(index: currentIndex, children: children)),
          ],
        ),
      );
    } else if (isTablet) {
      // Tablet Navigation Rail
      return Scaffold(
        body: Row(
          children: [
            NavigationRail(
              selectedIndex: currentIndex,
              onDestinationSelected: onIndexChanged,
              backgroundColor: isDark ? AppColors.darkSurface : AppColors.lightSurface,
              indicatorColor: AppColors.primary.withValues(alpha: 0.15),
              labelType: NavigationRailLabelType.selected,
              leading: Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Image.asset(
                  'assets/nexdrop-logo.png',
                  width: 32,
                  height: 32,
                  errorBuilder: (_, __, ___) => Container(
                    width: 32,
                    height: 32,
                    decoration: BoxDecoration(
                      color: AppColors.primary,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: const Icon(Icons.bolt_rounded, color: Colors.white, size: 20),
                  ),
                ),
              ),
              destinations: navItems
                  .map((it) => NavigationRailDestination(
                        icon: Icon(it.icon),
                        label: Text(it.label),
                      ))
                  .toList(),
            ),
            const VerticalDivider(width: 1),
            Expanded(child: IndexedStack(index: currentIndex, children: children)),
          ],
        ),
      );
    } else {
      // Phone Bottom Navigation Bar
      return Scaffold(
        body: IndexedStack(index: currentIndex, children: children),
        bottomNavigationBar: NavigationBar(
          selectedIndex: currentIndex,
          onDestinationSelected: onIndexChanged,
          destinations: navItems
              .map((it) => NavigationDestination(
                    icon: Icon(it.icon),
                    label: it.label,
                  ))
              .toList(),
        ),
      );
    }
  }
}

class _NavItem {
  final IconData icon;
  final String label;
  const _NavItem({required this.icon, required this.label});
}
