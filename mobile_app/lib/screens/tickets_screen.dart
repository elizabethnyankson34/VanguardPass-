import 'package:flutter/material.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class TicketsScreen extends StatefulWidget {
  const TicketsScreen({super.key});

  @override
  State<TicketsScreen> createState() => _TicketsScreenState();
}

class _TicketsScreenState extends State<TicketsScreen> {
  final _client = Supabase.instance.client;
  List<Map<String, dynamic>> _bookings = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _loadBookings();
  }

  Future<void> _loadBookings() async {
    setState(() => _loading = true);
    final userId = _client.auth.currentUser!.id;
    final res = await _client
        .from('bookings')
        .select('*, events(title, venue_name, starts_at), tickets(*)')
        .eq('user_id', userId)
        .order('created_at', ascending: false);

    setState(() {
      _bookings = List<Map<String, dynamic>>.from(res as List);
      _loading = false;
    });
  }

  Future<void> _cancelBooking(String bookingId) async {
    await _client.rpc('cancel_secure_booking', params: {
      'p_booking_id': bookingId,
      'p_reason': 'Cancelled from VanguardPass Mobile App',
    });
    _loadBookings();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('My Tickets & QR Passes')),
      body: RefreshIndicator(
        onRefresh: _loadBookings,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : _bookings.isEmpty
                ? const Center(child: Text('No bookings found yet.'))
                : ListView.builder(
                    padding: const EdgeInsets.all(16),
                    itemCount: _bookings.length,
                    itemBuilder: (ctx, i) {
                      final booking = _bookings[i];
                      final tickets = List<Map<String, dynamic>>.from(booking['tickets'] ?? []);
                      final event = booking['events'] ?? {};

                      return Card(
                        margin: const EdgeInsets.only(bottom: 16),
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    booking['booking_reference'],
                                    style: const TextStyle(fontFamily: 'monospace', fontWeight: FontWeight.bold),
                                  ),
                                  Text(
                                    booking['status'].toString().toUpperCase(),
                                    style: TextStyle(
                                      color: booking['status'] == 'confirmed' ? Colors.green[700] : Colors.red[700],
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 6),
                              Text(event['title'] ?? '', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                              const Divider(height: 24),
                              ...tickets.map((t) => Padding(
                                    padding: const EdgeInsets.only(bottom: 12),
                                    child: Row(
                                      children: [
                                        QrImageView(
                                          data: t['qr_payload'],
                                          size: 96,
                                          backgroundColor: Colors.white,
                                        ),
                                        const SizedBox(width: 14),
                                        Expanded(
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(t['ticket_number'], style: const TextStyle(fontFamily: 'monospace', fontWeight: FontWeight.w600)),
                                              Text('Holder: ${t['holder_name']}'),
                                              Text('Status: ${t['status']}'),
                                            ],
                                          ),
                                        ),
                                      ],
                                    ),
                                  )),
                              if (booking['status'] == 'confirmed')
                                OutlinedButton(
                                  onPressed: () => _cancelBooking(booking['id']),
                                  child: const Text('Cancel Booking'),
                                ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
      ),
    );
  }
}
