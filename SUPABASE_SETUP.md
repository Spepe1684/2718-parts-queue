# Parts Queue Supabase Setup

The app uses Supabase for its shared queue. It does not silently fall back to
browser-local part storage when Supabase is missing or unavailable.

## Create and configure the Supabase project

1. Create a Supabase project (or prepare a compatible self-hosted project).
2. Open the project's SQL Editor and run [`supabase/schema.sql`](./supabase/schema.sql).
   This creates the `public.parts` table, enables row-level security, grants
   access to the public browser key, and enables the table for Realtime updates.
3. In the Supabase project's API settings, copy the Project URL and the
   **public anon/publishable key**. Never use a secret or service-role key in
   this browser app.
4. Open the Parts Queue, click the connection status button, and enter the
   Project URL and public key under **Supabase shared parts queue**. Save.
   Repeat this setup once in each browser/device; these settings are stored in
   that browser's local storage.
5. Confirm the status reads **Supabase Connected**. Add a test part and verify
   that it appears in another configured browser.

The setup uses the Supabase public key, so data access is governed by the SQL
policies, not by keeping that key secret. The included policies intentionally
allow anyone with the app URL to read, add, update, and delete queue entries.
Do not put sensitive information in this queue. If access needs to be limited
to team members, replace the public policies with authenticated-user policies
before deployment.

## Publish the app

The app is static and needs no build step. Publish the repository root with
GitHub Pages or another static host, and configure the host to deploy from the
desired branch on each push. Serve the app over HTTPS. For self-hosted
Supabase, use its HTTPS Project URL and public key in the same settings form.

## Existing queue data

Supabase starts with an empty queue. Existing data in browser local storage or
Firebase is not automatically copied; export and preserve any data you need
before switching. The app's CSV export remains available after the Supabase
queue is connected.
