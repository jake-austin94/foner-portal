# Quotes, invoices and payment

A cleaner emails a quote from a job, the homeowner accepts it on `quote.html`, and the same record becomes the invoice.
**Off for every business until `clients.invoicing_enabled` is true.** With it off, nothing in the app changes and the new tables are never read.

| Piece | Where |
|---|---|
| Tables `job_docs`, `job_payments`, `payment_settings` | `supabase/migrations/20261229140000_quotes_and_invoices.sql` |
| Everything the app and homeowner do | `supabase/functions/quotes` (rules and email in `logic.js`, tests beside it) |
| Card payments and refunds coming back from Stripe | `supabase/functions/quotes-webhook` |
| Screens | `app.js` ("quotes, invoices and getting paid"), `quote.html`, `quote.js` |

Money is whole pence. What's owed is worked out from `job_payments`, never stored. The browser can only read these tables.
No VAT: none of foner's customers charge it. A VAT-registered business needs a VAT invoice layout first.

## Going live, step 1: quotes, invoices and bank transfer

1. Turn on database backups (Supabase paid plan) before real invoices go in.
2. Apply the migration.
3. `supabase functions deploy quotes --no-verify-jwt` (homeowners have no login; the function checks each caller itself).
4. n8n "foner - customer emails", Send Customer Email node: Reply To `{{ $json.body.reply_to || 'foner.uk@gmail.com' }}`, Sender Name `{{ $json.body.sender_name || 'foner' }}`. Without this, homeowners' replies go to foner, not the cleaner.
5. Merge the branch, then set `invoicing_enabled` for one business and try a real quote to yourself.
6. Have the homeowner cancellation wording checked before other businesses use it. `quote.html` doesn't have any yet.

## Step 2: card payments (optional per business)

Direct charges on the cleaner's own Stripe account (Accounts v2, full Dashboard). Stripe collects its fees from them and foner takes none.

1. Set up Connect on foner's Stripe account and give the restricted key write access to Connect accounts, account links and Checkout Sessions on connected accounts.
2. `supabase functions deploy quotes-webhook --no-verify-jwt`
3. Stripe → Webhooks → add `https://lkfriflskqyvwaknzbet.supabase.co/functions/v1/quotes-webhook`, **Events from: Connected accounts**, with `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`. Save its secret as `STRIPE_CONNECT_WEBHOOK_SECRET`.
   Card buttons stay hidden until that secret exists.
4. Try it in a Stripe sandbox first. So far it has only been tested against a stand-in for Stripe.

## Step 3: paid texts

Set `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY`, `TWILIO_API_SECRET` and `TWILIO_FROM`, then `clients.texts_enabled` for each business that pays for them. Nothing counts or bills texts yet.
