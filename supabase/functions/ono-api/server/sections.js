// The 12 knowledge-base sections. Add or edit sections here only.
export const SECTIONS = [
  { id: 'company_basics', title: 'Company Basics', icon: 'building', needs: 'company name, what the business does, industry, since when, size (team/branches), website' },
  { id: 'owner_story', title: 'Owner & Story', icon: 'user', needs: "owner's name and role, why the business was started, key milestones or achievements" },
  { id: 'products_pricing', title: 'Products & Pricing', icon: 'tag', needs: 'main products/services, price or price range of each, packages, best seller' },
  { id: 'ideal_customer', title: 'Ideal Customer', icon: 'target', needs: 'who buys (age group, profession, business type), their main problem, where they come from (city/area)' },
  { id: 'usp_competitors', title: 'USP & Competitors', icon: 'star', needs: 'why customers choose them over others, main competitors, proof points (reviews, results, awards)' },
  { id: 'marketing_leads', title: 'Marketing & Leads', icon: 'megaphone', needs: 'where leads come from (ads, Instagram, referrals, walk-ins), monthly lead volume, what is currently working' },
  { id: 'sales_process', title: 'Sales Process', icon: 'handshake', needs: 'steps from enquiry to payment, who handles leads, common customer objections and how they are answered, questions to qualify a lead' },
  { id: 'revenue_goals', title: 'Revenue & Goals', icon: 'trending', needs: 'current monthly revenue range, average ticket size, target for the next 6-12 months, biggest growth challenge' },
  { id: 'team_roles', title: 'Team & Roles', icon: 'users', needs: 'key team members and their roles, who the lead/sales contact person is' },
  { id: 'locations_timings', title: 'Locations & Timings', icon: 'mapPin', needs: 'address/areas served, working days and hours, best time to call customers' },
  { id: 'policies_faqs', title: 'Policies & FAQs', icon: 'clipboard', needs: 'payment modes, refund/cancellation policy, current offers, the top questions customers ask' },
  { id: 'brand_tone', title: 'Brand Tone & Language', icon: 'speech', needs: 'how the brand should sound (formal/friendly), languages customers prefer, words or claims to avoid' },
];

export const SECTION_IDS = SECTIONS.map((s) => s.id);

// How many complete sections unlock "Create Employee".
export const UNLOCK_AT = 8;

export const LANGUAGES = ['English', 'Hindi', 'Gujarati', 'Hinglish', 'Marathi'];
