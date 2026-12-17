-- HR: pay slip in parts (Basic / HRA / Conveyance / Bonus, PF / ESIC / PT / TDS), a company stamp, and
-- offer / experience letter templates. Added columns only; nothing changes until a workspace fills them in.
alter table public.hr_settings
  add column if not exists slip_stamp text,            -- data: URL of the company stamp
  add column if not exists slip_email text,            -- printed at the foot of slips and letters
  add column if not exists slip_tagline text,          -- line under the company name, e.g. "Private Limited"
  add column if not exists pay_structure jsonb,        -- null = one amount (as before); else the % split
  add column if not exists offer_letter text,          -- template with {name}, {designation}, ...
  add column if not exists experience_letter text;

alter table public.hr_staff
  add column if not exists salutation text,            -- Mr. / Ms. / Mrs. (letters: he / she)
  add column if not exists monthly_ctc numeric,
  add column if not exists esic_ip text,
  add column if not exists tds numeric,                -- monthly TDS (₹)
  add column if not exists relieving_date date;

alter table public.hr_salaries
  add column if not exists parts jsonb,                -- the month's split, kept as it was when made
  add column if not exists statutory numeric not null default 0; -- PF + ESIC + PT + TDS taken off (part of net)
