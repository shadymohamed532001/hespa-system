import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hesba_desktop/core/network/api_client.dart';
import 'package:hesba_desktop/core/theme/app_theme.dart';
import 'package:hesba_desktop/features/auth/session_controller.dart';
import 'package:hesba_desktop/features/wallets/wallets_page.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _WalletsAdapter implements HttpClientAdapter {
  final patches = <String, Map<String, dynamic>>{};

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    Object body = <dynamic>[];
    final path = options.uri.path;
    if (options.method == 'PATCH') {
      patches[path] = Map<String, dynamic>.from(options.data as Map);
      body = {'id': 'bank', 'unlimited': false};
    } else if (path.endsWith('/wallets')) {
      body = [
        {
          'id': 'bank',
          'name': 'InstaPay المحل',
          'ownerName': 'صاحب المحل',
          'type': 'instapay',
          'active': true,
          'unlimited': true,
          'balance': 250000,
          'dailyTopUp': 70000,
          'monthlyTopUp': 250000,
          'commissionBalance': 0,
        },
        {
          'id': 'full',
          'name': 'محفظة مليانة',
          'ownerName': 'موظف',
          'type': 'vodafone_cash',
          'active': true,
          'unlimited': false,
          'balance': 1000,
          'dailyTopUp': 0,
          'monthlyTopUp': 200000,
          'commissionBalance': 0,
        },
      ];
    }
    return ResponseBody.fromString(
      jsonEncode(body),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }
}

Future<_WalletsAdapter> _pump(
  WidgetTester tester, {
  String role = 'admin',
}) async {
  SharedPreferences.setMockInitialValues({});
  await initializeDateFormatting('ar');
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(2000, 1400);
  addTearDown(tester.view.reset);
  final adapter = _WalletsAdapter();
  final session = SessionController(
    ApiClient(
      baseUrl: 'https://example.test/api',
      adapter: adapter,
      retryBaseDelay: Duration.zero,
      delay: (_) async {},
    )..setToken('t'),
  )..role = role;
  await tester.pumpWidget(
    MaterialApp(
      theme: hesbaTheme(),
      home: Scaffold(body: WalletsPage(session: session)),
    ),
  );
  await tester.pumpAndSettle();
  return adapter;
}

void main() {
  testWidgets('an unlimited wallet is badged and never shows limit warnings', (
    tester,
  ) async {
    await _pump(tester);

    expect(find.text('بدون حد'), findsOneWidget);
    expect(find.text('70,000 ج.م / بدون حد'), findsOneWidget);
    expect(find.text('250,000 ج.م / بدون حد'), findsOneWidget);
    // Only the limited wallet at 200,000 this month gets the warning badge.
    expect(find.text('تحذير'), findsOneWidget);
  });

  testWidgets('an admin can restore the limits from the manage dialog', (
    tester,
  ) async {
    final adapter = await _pump(tester);

    await tester.tap(find.widgetWithText(OutlinedButton, 'إدارة').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('رجّع الحد اليومي والشهري'));
    await tester.pumpAndSettle();

    expect(adapter.patches['/api/wallets/bank/limits'], {'unlimited': false});
  });
}
