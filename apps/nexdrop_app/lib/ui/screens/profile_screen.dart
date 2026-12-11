import 'package:flutter/material.dart';
import '../../auth/models/user_model.dart';
import '../../auth/services/auth_service.dart';
import '../theme/app_theme.dart';

class ProfileScreen extends StatefulWidget {
  final AuthService authService;
  final String deviceId;
  final String deviceName;

  const ProfileScreen({
    super.key,
    required this.authService,
    required this.deviceId,
    required this.deviceName,
  });

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final _emailCtrl = TextEditingController();
  final _passCtrl = TextEditingController();
  final _nameCtrl = TextEditingController();
  bool _isRegistering = false;
  String? _errorMessage;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _passCtrl.dispose();
    _nameCtrl.dispose();
    super.dispose();
  }

  void _submitAuth() async {
    setState(() => _errorMessage = null);
    try {
      if (_isRegistering) {
        await widget.authService.register(
          email: _emailCtrl.text.trim(),
          password: _passCtrl.text.trim(),
          name: _nameCtrl.text.trim(),
          deviceId: widget.deviceId,
          deviceName: widget.deviceName,
        );
      } else {
        await widget.authService.login(
          email: _emailCtrl.text.trim(),
          password: _passCtrl.text.trim(),
          deviceId: widget.deviceId,
          deviceName: widget.deviceName,
        );
      }
      setState(() {});
    } catch (e) {
      setState(() => _errorMessage = e.toString().replaceAll('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final user = widget.authService.currentUser;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Account & Profile', style: TextStyle(fontWeight: FontWeight.w700)),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: user != null ? _buildAuthenticatedProfile(user, isDark) : _buildAnonymousState(isDark),
        ),
      ),
    );
  }

  Widget _buildAuthenticatedProfile(NexDropUser user, bool isDark) {
    return Column(
      children: [
        // Avatar & Info
        CircleAvatar(
          radius: 44,
          backgroundColor: AppColors.primary,
          child: Text(
            user.name.isNotEmpty ? user.name[0].toUpperCase() : 'U',
            style: const TextStyle(fontSize: 32, color: Colors.white, fontWeight: FontWeight.w700),
          ),
        ),
        const SizedBox(height: 16),
        Text(user.name, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
        const SizedBox(height: 4),
        Text(
          user.email,
          style: TextStyle(
            color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
            fontSize: 14,
          ),
        ),

        const SizedBox(height: 32),

        // Stats Row
        Container(
          padding: const EdgeInsets.symmetric(vertical: 20, horizontal: 16),
          decoration: BoxDecoration(
            color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceAround,
            children: [
              _buildStatItem('Files Sent', '${user.filesSent}', isDark),
              Container(width: 1, height: 36, color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
              _buildStatItem('Files Received', '${user.filesReceived}', isDark),
              Container(width: 1, height: 36, color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
              _buildStatItem('Total Transfers', '${user.totalTransfers}', isDark),
            ],
          ),
        ),

        const SizedBox(height: 40),

        SizedBox(
          width: double.infinity,
          height: 48,
          child: OutlinedButton.icon(
            onPressed: () async {
              await widget.authService.logout();
              setState(() {});
            },
            icon: const Icon(Icons.logout_rounded, color: AppColors.error),
            label: const Text('Sign Out', style: TextStyle(color: AppColors.error)),
          ),
        ),
      ],
    );
  }

  Widget _buildStatItem(String label, String value, bool isDark) {
    return Column(
      children: [
        Text(value, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
        const SizedBox(height: 4),
        Text(
          label,
          style: TextStyle(
            fontSize: 11,
            color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
          ),
        ),
      ],
    );
  }

  Widget _buildAnonymousState(bool isDark) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: AppColors.primary.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: AppColors.primary.withValues(alpha: 0.2)),
          ),
          child: Row(
            children: [
              const Icon(Icons.shield_outlined, color: AppColors.primary, size: 28),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Anonymous Mode Active', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                    const SizedBox(height: 2),
                    Text(
                      'P2P transfers work without an account. Sign in to sync transfer history and view analytics across devices.',
                      style: TextStyle(
                        fontSize: 12,
                        color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),

        const SizedBox(height: 32),

        Text(
          _isRegistering ? 'Create NexDrop Account' : 'Sign In with Email',
          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 16),

        if (_isRegistering) ...[
          TextField(
            controller: _nameCtrl,
            decoration: const InputDecoration(labelText: 'Full Name', prefixIcon: Icon(Icons.person_outline)),
          ),
          const SizedBox(height: 14),
        ],

        TextField(
          controller: _emailCtrl,
          keyboardType: TextInputType.emailAddress,
          decoration: const InputDecoration(labelText: 'Email Address', prefixIcon: Icon(Icons.email_outlined)),
        ),
        const SizedBox(height: 14),

        TextField(
          controller: _passCtrl,
          obscureText: true,
          decoration: const InputDecoration(labelText: 'Password', prefixIcon: Icon(Icons.lock_outline)),
        ),

        if (_errorMessage != null) ...[
          const SizedBox(height: 12),
          Text(_errorMessage!, style: const TextStyle(color: AppColors.error, fontSize: 12)),
        ],

        const SizedBox(height: 20),

        ElevatedButton(
          onPressed: widget.authService.isLoading ? null : _submitAuth,
          child: widget.authService.isLoading
              ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
              : Text(_isRegistering ? 'Register' : 'Sign In'),
        ),

        const SizedBox(height: 14),

        TextButton(
          onPressed: () => setState(() => _isRegistering = !_isRegistering),
          child: Text(
            _isRegistering ? 'Already have an account? Sign In' : "Don't have an account? Register",
            style: const TextStyle(color: AppColors.primary),
          ),
        ),
      ],
    );
  }
}
