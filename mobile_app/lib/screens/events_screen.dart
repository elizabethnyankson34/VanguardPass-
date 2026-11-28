import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class EventsScreen extends StatefulWidget {
  const EventsScreen({super.key});

  @override
  State<EventsScreen> createState() => _EventsScreenState();
}

class _EventsScreenState extends State<EventsScreen> {
  final _client = Supabase.instance.client;
  String _search = '';
  List<Map<String, dynamic>> _events = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _loadEvents();
  }

  Future<void> _loadEvents() async {
    setState(() => _loading = true);
    final res = await _client
        .from('events')
        .select('*, event_categories(name), ticket_types(*)')
        .eq('status', 'published')
        .order('starts_at');
    setState(() {
      _events = List<Map<String, dynamic>>.from(res as List);
      _loading = false;
    });
  }

  Future<void> _openBookingSheet(Map<String, dynamic> event) async {
    final tiers = List<Map<String, dynamic>>.from(event['ticket_types'] ?? []);
    if (tiers.isEmpty) return;

    Map<String, dynamic> selectedTier = tiers.first;
    int quantity = 1;
    final user = _client.auth.currentUser!;

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (ctx, setSheetState) {
            return Padding(
              padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(event['title'], style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 6),
                  Text('${event['venue_name']} · ${event['city']}', style: const TextStyle(color: Color(0xFF475569))),
                  const SizedBox(height: 16),
                  DropdownButtonFormField<Map<String, dynamic>>(
                    value: selectedTier,
                    decoration: const InputDecoration(labelText: 'Ticket Category', border: OutlineInputBorder()),
                    items: tiers.map((t) {
                      final price = ((t['price_cents'] as int) / 100).toStringAsFixed(2);
                      return DropdownMenuItem(
                        value: t,
                        child: Text('${t['name']} (\$$price · ${t['available_quantity']} left)'),
                      );
                    }).toList(),
                    onChanged: (val) {
                      if (val != null) setSheetState(() => selectedTier = val);
                    },
                  ),
                  const SizedBox(height: 12),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text('Quantity'),
                      Row(
                        children: [
                          IconButton(
                            onPressed: quantity > 1 ? () => setSheetState(() => quantity--) : null,
                            icon: const Icon(Icons.remove_circle_outline),
                          ),
                          Text('$quantity', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                          IconButton(
                            onPressed: quantity < (selectedTier['max_per_order'] as int)
                                ? () => setSheetState(() => quantity++)
                                : null,
                            icon: const Icon(Icons.add_circle_outline),
                          ),
                        ],
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  FilledButton(
                    onPressed: () async {
                      try {
                        await _client.rpc('create_secure_booking', params: {
                          'p_event_id': event['id'],
                          'p_items': [
                            {'ticket_type_id': selectedTier['id'], 'quantity': quantity}
                          ],
                          'p_attendee_name': user.userMetadata?['full_name'] ?? user.email ?? 'Attendee',
                          'p_attendee_email': user.email ?? '',
                        });
                        if (ctx.mounted) Navigator.pop(ctx);
                        if (mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('Booking confirmed! Check My Tickets for your QR passes.')),
                          );
                          _loadEvents();
                        }
                      } catch (e) {
                        if (ctx.mounted) {
                          ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text('Booking failed: $e')));
                        }
                      }
                    },
                    child: const Text('Confirm Secure Booking'),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final filtered = _events.where((e) {
      if (_search.isEmpty) return true;
      final q = _search.toLowerCase();
      return (e['title'] as String).toLowerCase().contains(q) ||
          (e['city'] as String).toLowerCase().contains(q);
    }).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('VanguardPass Events')),
      body: RefreshIndicator(
        onRefresh: _loadEvents,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            TextField(
              onChanged: (v) => setState(() => _search = v),
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search events or cities...',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 16),
            if (_loading)
              const Center(child: Padding(padding: EdgeInsets.all(32), child: CircularProgressIndicator()))
            else
              ...filtered.map((ev) {
                final starts = DateFormat.yMMMd().format(DateTime.parse(ev['starts_at']));
                return Card(
                  margin: const EdgeInsets.only(bottom: 12),
                  child: ListTile(
                    contentPadding: const EdgeInsets.all(16),
                    title: Text(ev['title'], style: const TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: Text('$starts · ${ev['venue_name']}, ${ev['city']}\n${ev['summary']}'),
                    ),
                    trailing: FilledButton(
                      onPressed: () => _openBookingSheet(ev),
                      child: const Text('Book'),
                    ),
                  ),
                );
              }),
          ],
        ),
      ),
    );
  }
}
