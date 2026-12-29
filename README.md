# foner portal (app.foner.uk)

The customer portal for foner, the AI phone receptionist for UK trades. Plain HTML, CSS and JavaScript (no build step), hosted on GitHub Pages, backed by the `foner` Supabase project.

## What customers can do

- **Home**: who to ring back, with one-tap Call / WhatsApp / done; this month's calls, enquiries, messages, minutes used against their plan, and (if an average job value is set) the value of enquiries caught.
- **Calls**: every call, filterable (to do, enquiries, messages, no details) and searchable; each call has caller details, summary, recording, full transcript, notes, and "mark as done".
- **Receptionist**: their AI number and what the receptionist knows; ask for changes to business details, or suggest how calls should be handled. Every request shows its progress and your reply.
- **Account**: plan and billing (pay monthly or yearly, manage card and invoices), change password, add to home screen, help, sign out.
- **Admin** (foner only): all open requests across clients with status + reply, a business switcher, and "Import past calls".
- **Ads** (foner only): which adverts bring sign-ups, free months and paying customers. Per-ad funnel and cost per sign-up, trial and customer (from the `ad_performance` view), every foner.uk sign-up with a tap-to-update stage, and weekly ad spend entry. Sign-ups and visits come from `assets/track.js` on foner.uk.
- **Jobs (CRM)**: every enquiry call becomes a job automatically (repeat callers attach to the same customer). Stages: New enquiry → Quote visit booked → Quoted (£) → Won → Job booked → Completed, or Lost with a reason. One-tap "next step" sheets fill in dates and bookings.
- **Customers**: built from calls or added by hand (WhatsApp, Facebook, website, referral…), with every call, job and booking.
- **Calendar**: quote visits, jobs and call-backs; week agenda on phones, month grid on desktop; a private subscribe link puts bookings into Apple/Google Calendar (`calendar` function).
- **What foner made you**: calls → enquiries → quoted → won, £ quoted/won, win rate, average job, return on the foner subscription. Only jobs that started from a foner call count towards the headline.
- **Unread**: calls stay bold until opened; "Mark as unread" on any call.
- **Notifications** (businesses with `clients.push_enabled` on): turned on under Account, per phone. New call, or a caller who hung up without speaking (unless their number is withheld), straight away; job with no price at 6pm UK, once more two days later (booked visits wait until after the visit); chase reminders at 8am UK on the chase day. Tapping a price notification opens Add price, which sets the chase reminder. iPhones need foner on the Home Screen (iOS 16.4+).

## How data gets in

```
ElevenLabs post-call webhook → n8n "Roof & Render - Instant Call Email"
    ├─ existing email path (unchanged)
    └─ "Save Call to Portal" → Supabase function ingest-call
         (checks the ElevenLabs signature itself, finds the client by agent_id, stores the call)
```

Recordings are streamed on demand by the `call-audio` function (it checks the signed-in user can see the call first). They are never stored in Supabase.

## Supabase

- Project `foner`, ref `lkfriflskqyvwaknzbet`.
- Edge functions (source in `supabase/functions`): `ingest-call`, `call-audio`, `import-calls`, `calendar` (iCalendar feed, keyed by `clients.calendar_token`), `push` (notifications; timing rules in `rules.js`, tests with `node --test supabase/functions/push/rules.test.mjs`).
- Billing (Stripe): `stripe-checkout`, `stripe-portal`, `stripe-webhook`, `stripe-invoice-item`. Set-up, secrets and testing are in [BILLING.md](BILLING.md); webhook logic tests with `node --test supabase/functions/stripe-webhook/logic.test.mjs`.
- Secrets the functions need (Supabase → Edge Functions → Secrets):
  - `ELEVENLABS_WEBHOOK_SECRET`: the same signing secret the n8n Code node uses.
  - `ELEVENLABS_API_KEY`: an ElevenLabs key with read access to Conversational AI (for recordings and imports).
  - `STRIPE_SECRET_KEY` (a restricted `rk_` key) and `STRIPE_WEBHOOK_SECRET` (`whsec_`): for billing, see BILLING.md.
- Security: row-level security on every table. Owners see only their business (matched by their confirmed sign-in email in `client_members`); they can tick calls done, add notes and send requests, nothing else. Admins are listed in `admins`.

The first time a customer opens the portal, foner admins' phones get a notification (`client_members_first_open` trigger). To switch notifications on for a business, set `clients.push_enabled` to true. Sending runs from the `calls_push` database trigger and the `foner-push-reminders` cron job, and `push_log` stops anything going twice.

## Adding a customer to the portal

1. `clients` table: add or update the row (business name, owner first name, `agent_id`, AI number, notification email, plan, `details` JSON with `receptionist_name`, `services`, `areas`, `flags`, `never_says`, `hours`).
2. Supabase → Authentication → Users → **Add user** → email + temporary password, tick **Auto confirm**.
3. `client_members`: add `(client_id, email)` in lower case.
4. In the portal, Admin → **Import past calls** with that business selected.
5. Send them the link and temporary password; they can change it under Account.

### Website only, no receptionist

Set `details` to `{"website_only": true}` and leave `agent_id` empty. They get Home, Enquiries (website forms), Website (visitor numbers) and Settings (with Plan and billing); everything about calls, jobs and the receptionist is hidden. To charge them, make a monthly price in Stripe with its own lookup key, then set `price_lookup_key` and `monthly_price`; without those they are offered the £49 receptionist plan. Keep `push_enabled` off: the 6pm price and 8am chase reminders need the Jobs screens. Link their site by setting `web_sites.client_id`; skip step 4.

## Look

`styles.css` holds the layout and colours. `glass.css` loads after it and adds the Liquid Glass look; removing its line from `index.html` puts the plain look back.

## Local preview

Any static server works, e.g. `python3 -m http.server` in this folder, then open http://localhost:8000. Add `http://localhost:8000` to Supabase → Authentication → URL Configuration if you test sign-in emails.
