# Worker logins

An owner adds a worker by name and email, and picks them under "Who's doing it" on a booking. The worker
signs in at app.foner.uk and sees only those bookings: time, customer's name and number, address, title and
notes. They can call, get directions, mark it done and leave a note. No prices, calls or other customers.

**How access works.** Workers are not in `client_members`, so every table's security rules refuse them. They
can only call `worker_me`, `worker_diary` and `worker_update`, which check on every call that the worker is
still active. Never add a worker to `client_members`: that makes them an owner.

## Going live
1. Apply `supabase/migrations/20261229150000_worker_logins.sql`.
2. Deploy the `team` function with JWT verification **off** (it checks each caller itself).
3. Merge the branch.
4. `update clients set team_enabled = true where id = '<business>'`. It's off for everyone until then, and
   setting it back to false cuts off that business's workers at once.

## Not included yet
- Workers aren't told when a booking is added or changed: they see it when they open the app.
- It needs signal. Expenses and time tracking aren't covered.
