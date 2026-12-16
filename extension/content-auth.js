// Runs only on the Reelo site. Passes the signed-in account to the extension so recordings
// upload to *your* library. The session never leaves your browser except to Reelo itself.
(() => {
	const KEY = "recordly-cloud-auth";
	let last = "";
	const sync = () => {
		let raw = null;
		try {
			raw = localStorage.getItem(KEY);
		} catch {
			return;
		}
		if (raw === last) return;
		last = raw ?? "";
		let session = null;
		try {
			const parsed = raw ? JSON.parse(raw) : null;
			if (parsed?.access_token) session = parsed;
		} catch {
			/* ignore */
		}
		chrome.runtime.sendMessage({ type: "reelo-session", session }).catch(() => undefined);
	};
	sync();
	window.addEventListener("storage", sync);
	setInterval(sync, 4000);
})();
