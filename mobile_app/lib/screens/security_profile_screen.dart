import 'package:flutter/material.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class SecurityProfileScreen extends StatefulWidget {
  final VoidCallback onMfaUpdated;
  const SecurityProfileScreen({super.key, required this.onMfaUpdated});

  @override
  State<SecurityProfileScreen> createState() => _SecurityProfileScreenState();
}

class _SecurityProfileScreenState extends State<SecurityProfileScreen> {
  final _client = Supabase.instance.client;
  final _otpCtrl = TextEditingController();
  bool _hasVerifiedTotp = false;
  String? _pendingFactorId;
  String? _totpUri;
  String? _totpSecret;
  String? _statusMsg;

  @override
  void initState() {
    super.initState();
    _checkFactors();
  }

  Future<void> _checkFactors() async {
    final factors = await _client.auth.mfa.listFactors();
    setState(() {
      _hasVerifiedTotp = factors.totp.any((f) => f.status == FactorStatus.verified);
    });
  }

  Future<void> _enrollTotp() async {
    final res = await _client.auth.mfa.enroll(
      factorType: FactorType.totp,
      friendlyName: 'VanguardPass Mobile TOTP',
    );
    setState(() {
      _pendingFactorId = res.id;
      _totpUri = res.totp?.uri;
      _totpSecret = res.totp?.secret;
    });
  }

  Future<void> _verifyEnrollment() async {
    if (_pendingFactorId == null) return;
    final ch = await _client.auth.mfa.challenge(factorId: _pendingFactorId!);
    await _client.auth.mfa.verify(
      factorId: _pendingFactorId!,
      challengeId: ch.id,
      code: _otpCtrl.text.trim(),
    );
    setState(() {
      _pendingFactorId = null;
      _totpUri = null;
      _totpSecret = null;
      _statusMsg = '2FA activated successfully.';
    });
    await _checkFactors();
    widget.onMfaUpdated();
  }

  @override
  Widget build(BuildContext context) {
    final user = _client.auth.currentUser;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Security & Profile'),
        actions: [
          IconButton(
            onPressed: () => _client.auth.signOut(),
            icon: const Icon(Icons.logout),
            tooltip: 'Sign Out',
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(user?.email ?? ''),
            subtitle: Text('2FA Status: ${_hasVerifiedTotp ? "Active (AAL2)" : "Not Enrolled"}'),
          ),
          const Divider(height: 28),
          if (_statusMsg != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_statusMsg!, style: const TextStyle(color: Color(0xFF047857))),
            ),
          if (!_hasVerifiedTotp && _totpUri == null)
            FilledButton.icon(
              onPressed: _enrollTotp,
              icon: const Icon(Icons.qr_code),
              label: const Text('Enable TOTP 2FA'),
            ),
          if (_totpUri != null) ...[
            Center(child: QrImageView(data: _totpUri!, size: 180, backgroundColor: Colors.white)),
            const SizedBox(height: 10),
            SelectableText('Secret: $_totpSecret', textAlign: TextAlign.center),
            const SizedBox(height: 12),
            TextField(
              controller: _otpCtrl,
              keyboardType: TextInputType.number,
              maxLength: 6,
              decoration: const InputDecoration(
                labelText: 'Enter 6-digit verification code',
                border: OutlineInputBorder(),
              ),
            ),
            FilledButton(
              onPressed: _verifyEnrollment,
              child: const Text('Verify & Activate 2FA'),
            ),
          ],
        ],
      ),
    );
  }
}
