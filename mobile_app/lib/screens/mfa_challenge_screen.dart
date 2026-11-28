import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class MfaChallengeScreen extends StatefulWidget {
  final VoidCallback onVerified;
  const MfaChallengeScreen({super.key, required this.onVerified});

  @override
  State<MfaChallengeScreen> createState() => _MfaChallengeScreenState();
}

class _MfaChallengeScreenState extends State<MfaChallengeScreen> {
  final _codeCtrl = TextEditingController();
  bool _verifying = false;
  String? _error;

  Future<void> _verifyTotp() async {
    setState(() {
      _verifying = true;
      _error = null;
    });

    try {
      final mfa = Supabase.instance.client.auth.mfa;
      final factors = await mfa.listFactors();
      final totpFactor = factors.totp.firstWhere(
        (f) => f.status == FactorStatus.verified,
        orElse: () => throw const AuthException('No verified TOTP factor found.'),
      );

      final challenge = await mfa.challenge(factorId: totpFactor.id);
      await mfa.verify(
        factorId: totpFactor.id,
        challengeId: challenge.id,
        code: _codeCtrl.text.trim(),
      );

      widget.onVerified();
    } on AuthException catch (e) {
      setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('2FA Verification'),
        actions: [
          TextButton(
            onPressed: () => Supabase.instance.client.auth.signOut(),
            child: const Text('Sign Out'),
          ),
        ],
      ),
      body: Padding(
        padding: const EdgeInsets.all(24),
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 400),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Icon(Icons.security, size: 48, color: Color(0xFF1D4ED8)),
                const SizedBox(height: 16),
                const Text(
                  'Enter 6-Digit Authenticator Code',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 8),
                const Text(
                  'Two-Factor Authentication is active on your account. Enter the code from Google Authenticator, Microsoft Authenticator, or Authy.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Color(0xFF475569), fontSize: 13),
                ),
                const SizedBox(height: 20),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Text(_error!, style: const TextStyle(color: Colors.red), textAlign: TextAlign.center),
                  ),
                TextField(
                  controller: _codeCtrl,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 22, letterSpacing: 6),
                  decoration: const InputDecoration(
                    hintText: '000000',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: _verifying ? null : _verifyTotp,
                  child: Text(_verifying ? 'Verifying...' : 'Verify & Unlock'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
