import 'dart:convert';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import '../../core/config/app_config.dart';
import '../models/user_model.dart';

class AuthService {
  final _storage = const FlutterSecureStorage();
  static const _tokenKey = 'nexdrop_auth_token';

  NexDropUser? _currentUser;
  bool _isLoading = false;

  NexDropUser? get currentUser => _currentUser;
  bool get isAuthenticated => _currentUser != null;
  bool get isLoading => _isLoading;

  final String baseUrl;

  AuthService({String? serverUrl}) : baseUrl = serverUrl ?? AppConfig.defaultSignalingUrl;

  Future<void> init() async {
    final token = await _storage.read(key: _tokenKey);
    if (token != null && token.isNotEmpty) {
      await fetchCurrentUser(token);
    }
  }

  Future<NexDropUser?> login({
    required String email,
    required String password,
    required String deviceId,
    required String deviceName,
  }) async {
    _isLoading = true;
    try {
      final res = await http.post(
        Uri.parse('$baseUrl/api/auth/login'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'email': email,
          'password': password,
          'deviceId': deviceId,
          'deviceName': deviceName,
          'platform': AppConfig.getPlatformName(),
        }),
      );

      final data = jsonDecode(res.body);
      if (res.statusCode == 200 && data['token'] != null) {
        final token = data['token'] as String;
        await _storage.write(key: _tokenKey, value: token);
        _currentUser = NexDropUser.fromJson(data['user'] as Map<String, dynamic>, token: token);
        return _currentUser;
      } else {
        throw Exception(data['error'] ?? 'Login failed');
      }
    } finally {
      _isLoading = false;
    }
  }

  Future<NexDropUser?> register({
    required String email,
    required String password,
    required String name,
    required String deviceId,
    required String deviceName,
  }) async {
    _isLoading = true;
    try {
      final res = await http.post(
        Uri.parse('$baseUrl/api/auth/register'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'email': email,
          'password': password,
          'name': name,
          'deviceId': deviceId,
          'deviceName': deviceName,
          'platform': AppConfig.getPlatformName(),
        }),
      );

      final data = jsonDecode(res.body);
      if (res.statusCode == 201 && data['token'] != null) {
        final token = data['token'] as String;
        await _storage.write(key: _tokenKey, value: token);
        _currentUser = NexDropUser.fromJson(data['user'] as Map<String, dynamic>, token: token);
        return _currentUser;
      } else {
        throw Exception(data['error'] ?? 'Registration failed');
      }
    } finally {
      _isLoading = false;
    }
  }

  Future<NexDropUser?> googleAuth({
    required String credential,
    required String deviceId,
    required String deviceName,
  }) async {
    _isLoading = true;
    try {
      final res = await http.post(
        Uri.parse('$baseUrl/api/auth/google'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'credential': credential,
          'deviceId': deviceId,
          'deviceName': deviceName,
          'platform': AppConfig.getPlatformName(),
        }),
      );

      final data = jsonDecode(res.body);
      if (res.statusCode == 200 && data['token'] != null) {
        final token = data['token'] as String;
        await _storage.write(key: _tokenKey, value: token);
        _currentUser = NexDropUser.fromJson(data['user'] as Map<String, dynamic>, token: token);
        return _currentUser;
      } else {
        throw Exception(data['error'] ?? 'Google auth failed');
      }
    } finally {
      _isLoading = false;
    }
  }

  Future<NexDropUser?> fetchCurrentUser(String token) async {
    try {
      final res = await http.get(
        Uri.parse('$baseUrl/api/auth/me'),
        headers: {'Authorization': 'Bearer $token'},
      );

      if (res.statusCode == 200) {
        final data = jsonDecode(res.body);
        _currentUser = NexDropUser.fromJson(data['user'] as Map<String, dynamic>, token: token);
        return _currentUser;
      } else {
        await logout();
        return null;
      }
    } catch (e) {
      return null;
    }
  }

  Future<void> logout() async {
    if (_currentUser?.token != null) {
      try {
        await http.post(
          Uri.parse('$baseUrl/api/auth/logout'),
          headers: {'Authorization': 'Bearer ${_currentUser!.token}'},
        );
      } catch (e) {
        // Logout network error ignored
      }
    }
    await _storage.delete(key: _tokenKey);
    _currentUser = null;
  }
}
