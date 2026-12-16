import { REELO_ORIGIN } from "./config.js";
import { setSession } from "./shared.js";

// The Reelo site (content-auth.js) shares the signed-in session; "null" means signed out.
chrome.runtime.onMessage.addListener((message, sender) => {
	if (message?.type === "reelo-session" && sender.url?.startsWith(REELO_ORIGIN)) {
		void setSession(message.session);
	}
});

chrome.runtime.onInstalled.addListener((details) => {
	if (details.reason === "install") void chrome.tabs.create({ url: `${REELO_ORIGIN}/library` });
});
