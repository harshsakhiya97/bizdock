-- Billing → Payments: public.tm_payment_rows(p_tenant, p_q, p_from, p_to, p_status, p_offset, p_limit) → { total, rows
-- (payment + its purchase / invoice and buyer), stats (count, received, pending, invoices) }; same access as
-- tm_payments_page. Full definition applied live on 29 Nov 2026.
create index if not exists purchase_payments_purchase on public.purchase_payments (purchase_id);
-- Dr. Amiett Kumar (data only): extra_pages + '/webinars', '/tm-payment-rows', '/teams-roles', 'single-business';
-- labels: Lead / Leads no longer renamed to Enquiry / Enquiries.
