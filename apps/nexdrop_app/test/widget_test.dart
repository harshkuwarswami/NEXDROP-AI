import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:nexdrop_app/main.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({
      'nexdrop_device_id': 'test_dev_123',
      'nexdrop_device_name': 'Test Device',
      'nexdrop_signaling_url': 'http://127.0.0.1:4000',
    });
  });

  testWidgets('NexDrop App loads and renders main UI shell', (WidgetTester tester) async {
    await tester.pumpWidget(const NexDropApp());
    await tester.pump();
    expect(find.text('NexDrop'), findsWidgets);
  });
}
