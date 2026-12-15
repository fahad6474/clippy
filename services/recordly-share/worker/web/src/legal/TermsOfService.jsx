import { RecordlyLegalDocument as Legal } from "./RecordlyLegalDocument";

export const termsTitle = "Terms of service";
export const termsDescription = "The terms for Reelo accounts and cloud sharing.";

export default function TermsOfService() {
	return (
		<Legal title={termsTitle} description={termsDescription}>
			<h2>1. Scope and agreement</h2>
			<p>
				These terms govern the hosted Reelo service: accounts, cloud storage of the
				recordings you publish and the share pages that display them. Read them together
				with the <a href="/privacy">privacy policy</a>. The open-source software Reelo is
				built on remains governed by its own licences, and these terms do not remove rights
				those licences give you.
			</p>
			<p>
				You must have the authority and legal capacity to agree to these terms. If you need
				a parent’s or guardian’s permission under applicable law, involve them before
				creating an account. If you use Reelo for an organisation, you must be authorised to
				act for it.
			</p>
			<h2>2. Your account</h2>
			<p>
				Provide accurate account information, protect your sign-in methods and tell us if
				your account appears compromised. Do not share another person’s credentials,
				impersonate someone or try to access another account’s private library.
			</p>
			<h2>3. Your recordings and permissions</h2>
			<p>
				You keep ownership of the content you create or upload. You give the operator and
				its service providers the limited permission needed to store, process, display and
				deliver that content through the features you use, including generating thumbnails
				and serving your share links. We do not acquire ownership of your recordings.
			</p>
			<p>
				You are responsible for having the rights and permissions needed to record screens,
				people, voices, meetings, copyrighted works and personal or confidential
				information. Recording consent rules vary by location. Upload only content you are
				allowed to share.
			</p>
			<h2>4. Sharing and your own copies</h2>
			<p>
				Anyone who has an unprotected share link can watch and redistribute that recording.
				A password adds an access check but cannot stop an authorised viewer from copying
				what they can see. Do not treat a public link as confidential storage. Reelo hosts
				published videos; it is not a backup service, so keep your own copies of anything
				important.
			</p>
			<h2>5. The free service, storage limits and expiry</h2>
			<p>
				Reelo is currently free. Each account has a storage allowance, shown in your
				library, and the service as a whole has a capacity limit. An upload that would
				exceed either limit is refused. We may change a user’s allowance, including
				reducing it, and may raise it on request. Share links expire after 30 days unless
				you renew them, and expired recordings are removed. Uploads that are never
				completed are removed after about a day.
			</p>
			<h2>6. Acceptable use</h2>
			<p>You must not use Reelo to store or share content or behaviour that:</p>
			<ul>
				<li>is illegal, or infringes someone else’s copyright, privacy or other rights;</li>
				<li>
					sexually exploits or endangers children, or promotes violence, harassment or
					hatred;
				</li>
				<li>contains malware or is used for phishing, fraud or other deception;</li>
				<li>
					records or shares other people’s passwords, private information or confidential
					material without permission;
				</li>
				<li>
					overloads, probes or attacks the service, evades limits, or uses it mainly as
					free general-purpose file hosting.
				</li>
			</ul>
			<p>
				Viewers can report a recording from its share page. A report does not hide a
				recording by itself; the operator reviews reports and may act on them.
			</p>
			<h2>7. Moderation, suspension and termination</h2>
			<p>
				The operator may remove or block a recording, suspend an account or terminate an
				account when needed to enforce these terms, protect people or the service, or meet
				legal obligations. A suspended account cannot sign in to Reelo and its share links
				stop working. A terminated account’s recordings may be permanently deleted. Where
				reasonable we will explain why. You may stop using Reelo and delete your recordings
				at any time, and you may ask us to close your account.
			</p>
			<h2>8. Availability, changes and closure</h2>
			<p>
				Reelo is provided as it is and may be unavailable, change or be withdrawn. We do not
				promise uninterrupted service or that content will never be lost. If the service
				closes we will try to give reasonable notice so you can save your recordings.
			</p>
			<h2>9. Open-source software</h2>
			<p>
				Reelo is built on{" "}
				<a href="https://github.com/webadderallorg/Recordly" rel="noopener">
					Recordly
				</a>{" "}
				(GNU AGPL-3.0), which is itself based on OpenScreen, and its share service is
				adapted from Voom (MIT). The corresponding source code for Reelo is available at{" "}
				<a href="https://github.com/fahad6474/clippy" rel="noopener">
					github.com/fahad6474/clippy
				</a>
				. Reelo is not affiliated with or endorsed by Recordly.
			</p>
			<h2>10. Responsibility</h2>
			<p>
				To the extent the law allows, the operator is not liable for indirect or
				consequential loss, loss of data or loss of profit arising from your use of Reelo.
				Nothing in these terms limits any right or liability that cannot be limited under
				applicable law, including consumer rights.
			</p>
			<h2>11. Concerns and updates</h2>
			<p>
				If you have a concern about your account, a recording or these terms, contact us
				using the details below. We may update these terms; when we do, the version and
				effective date at the end of this page will change, and continuing to use Reelo
				after an update means you accept it.
			</p>
		</Legal>
	);
}
