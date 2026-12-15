export const LEGAL_VERSION = "2026-12-15";
export const legalDetails = {
	email: import.meta.env.PUBLIC_LEGAL_SUPPORT_EMAIL?.trim() || "",
	locations:
		import.meta.env.PUBLIC_LEGAL_PROCESSING_LOCATIONS?.trim() ||
		"Accounts are handled by Supabase in Asia Pacific (Mumbai, India). Recording files and sharing metadata are stored with Cloudflare, with storage placed in Eastern North America, and delivered through Cloudflare's global network. Google and other sign-in or email providers may process information in additional countries.",
	effectiveDate: import.meta.env.PUBLIC_LEGAL_EFFECTIVE_DATE?.trim() || "",
	approved: import.meta.env.PUBLIC_LEGAL_APPROVED === "true",
};
const values = [legalDetails.email, legalDetails.locations, legalDetails.effectiveDate];
export const legalReady = Boolean(
	legalDetails.approved &&
		legalDetails.email &&
		legalDetails.locations &&
		legalDetails.effectiveDate &&
		/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(legalDetails.email) &&
		/^\d{4}-\d{2}-\d{2}$/.test(legalDetails.effectiveDate) &&
		!values.some((value) =>
			/(?:example\.(?:com|org)|\[|\]|TODO|TBD|pending|placeholder)/i.test(value),
		),
);
