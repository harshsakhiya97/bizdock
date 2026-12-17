-- Invoices & Payments (TagMango course purchases): public.tm_payments_page(p_tenant, p_q, p_from, p_to, p_course, p_status,
-- p_offset, p_limit) → { total, rows (purchase + buyer), stats (count, gross, gst, refunds, refunded, buyers) }.
-- Who: anyone who sees every lead (lead_scope 'all') or has invoices:view. Full definition applied live on 29 Nov 2026.
create index if not exists purchases_tenant_date on public.purchases (tenant_id, purchase_date desc);
-- Dr. Amiett Kumar (same day, data only): extra_pages + 'no-funnels', '/tm-payments', 'ai-insights-button';
-- level-2 roles (Admin / HR and the lead roles) get ai_insights:view and team_report:view.
