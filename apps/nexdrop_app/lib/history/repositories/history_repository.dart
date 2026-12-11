import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/config/app_config.dart';
import '../models/history_item.dart';

class HistoryRepository {
  static const _localKey = 'nexdrop_local_history';
  final String baseUrl;

  HistoryRepository({String? serverUrl}) : baseUrl = serverUrl ?? AppConfig.defaultSignalingUrl;

  Future<List<TransferHistoryItem>> getHistory({String? token}) async {
    final List<TransferHistoryItem> items = [];

    // Always fetch local anonymous items
    final prefs = await SharedPreferences.getInstance();
    final localJson = prefs.getStringList(_localKey) ?? [];
    for (final str in localJson) {
      try {
        items.add(TransferHistoryItem.fromJson(jsonDecode(str)));
      } catch (e) {
        // Ignored malformed local item
      }
    }

    // If authenticated, fetch from backend
    if (token != null && token.isNotEmpty) {
      try {
        final res = await http.get(
          Uri.parse('$baseUrl/api/auth/history'),
          headers: {'Authorization': 'Bearer $token'},
        );
        if (res.statusCode == 200) {
          final data = jsonDecode(res.body);
          final serverList = data['history'] as List?;
          if (serverList != null) {
            for (final row in serverList) {
              items.add(TransferHistoryItem.fromJson(row as Map<String, dynamic>));
            }
          }
        }
      } catch (e) {
        // Backend history unreachable
      }
    }

    // Sort newest first
    items.sort((a, b) => b.createdAt.compareTo(a.createdAt));
    return items;
  }

  Future<void> addEntry(TransferHistoryItem item, {String? token}) async {
    final prefs = await SharedPreferences.getInstance();
    final list = prefs.getStringList(_localKey) ?? [];
    list.insert(0, jsonEncode(item.toJson()));
    if (list.length > 100) list.removeLast(); // Keep bounded
    await prefs.setStringList(_localKey, list);

    // If authenticated, also record to server
    if (token != null && token.isNotEmpty) {
      try {
        await http.post(
          Uri.parse('$baseUrl/api/auth/history'),
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $token',
          },
          body: jsonEncode(item.toJson()),
        );
      } catch (e) {
        // Backend record sync failed
      }
    }
  }

  Future<void> clearHistory({String? token}) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_localKey);

    if (token != null && token.isNotEmpty) {
      try {
        await http.delete(
          Uri.parse('$baseUrl/api/auth/history'),
          headers: {'Authorization': 'Bearer $token'},
        );
      } catch (e) {
        // Backend clear sync failed
      }
    }
  }
}
