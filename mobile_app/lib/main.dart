import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'screens/auth_screen.dart';
import 'screens/mfa_challenge_screen.dart';
import 'screens/events_screen.dart';
import 'screens/tickets_screen.dart';
import 'screens/security_profile_screen.dart';

// Provided at build/run time via:
// flutter run --dart-define=SUPABASE_URL=... --dart-define=SUPABASE_ANON_KEY=...
const String kSupabaseUrl = String.fromEnvironment('SUPABASE_URL', defaultValue: '');
const String kSupabaseAnonKey = String.fromEnvironment('SUPABASE_ANON_KEY', defaultValue: '');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  if (kSupabaseUrl.isNotEmpty && kSupabaseAnonKey.isNotEmpty) {
    await Supabase.initialize(
      url: kSupabaseUrl,
      anonKey: kSupabaseAnonKey,
    );
  }

  runApp(const VanguardPassApp());
}

class VanguardPassApp extends StatelessWidget {
  const VanguardPassApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'VanguardPass',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorSchemeSeed: const Color(0xFF1D4ED8),
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
      ),
      home: const AuthAndMfaGate(),
    );
  }
}

class AuthAndMfaGate extends StatefulWidget {
  const AuthAndMfaGate({super.key});

  @override
  State<AuthAndMfaGate> createState() => _AuthAndMfaGateState();
}

class _AuthAndMfaGateState extends State<AuthAndMfaGate> {
  int _navIndex = 0;

  bool get _isConfigured => kSupabaseUrl.isNotEmpty && kSupabaseAnonKey.isNotEmpty;

  @override
  Widget build(BuildContext context) {
    if (!_isConfigured) {
      return const Scaffold(
        body: Center(
          child: Padding(
            padding: EdgeInsets.all(24),
            child: Text(
              'Missing Supabase configuration. Launch with --dart-define=SUPABASE_URL=... and --dart-define=SUPABASE_ANON_KEY=...',
              textAlign: TextAlign.center,
            ),
          ),
        ),
      );
    }

    return StreamBuilder<AuthState>(
      stream: Supabase.instance.client.auth.onAuthStateChange,
      builder: (context, snapshot) {
        final session = Supabase.instance.client.auth.currentSession;
        if (session == null) {
          return const AuthScreen();
        }

        return FutureBuilder<AuthMFAGetAuthenticatorAssuranceLevelResponse>(
          future: Future.value(
            Supabase.instance.client.auth.mfa.getAuthenticatorAssuranceLevel(),
          ),
          builder: (context, aalSnap) {
            if (!aalSnap.hasData) {
              return const Scaffold(
                body: Center(child: CircularProgressIndicator()),
              );
            }

            final aal = aalSnap.data!;
            final needsMfa =
                aal.nextLevel == AuthenticatorAssuranceLevels.aal2 &&
                aal.currentLevel != AuthenticatorAssuranceLevels.aal2;

            if (needsMfa) {
              return MfaChallengeScreen(
                onVerified: () => setState(() {}),
              );
            }

            final pages = <Widget>[
              const EventsScreen(),
              const TicketsScreen(),
              SecurityProfileScreen(onMfaUpdated: () => setState(() {})),
            ];

            return Scaffold(
              body: pages[_navIndex],
              bottomNavigationBar: NavigationBar(
                selectedIndex: _navIndex,
                onDestinationSelected: (idx) => setState(() => _navIndex = idx),
                destinations: const [
                  NavigationDestination(icon: Icon(Icons.event), label: 'Events'),
                  NavigationDestination(icon: Icon(Icons.qr_code_2), label: 'My Tickets'),
                  NavigationDestination(icon: Icon(Icons.verified_user), label: 'Security'),
                ],
              ),
            );
          },
        );
      },
    );
  }
}
