// Collects cursor movement/clicks in the page while a Reelo recording is running, so Studio
// can auto-zoom. Idle otherwise. Only the recorded tab's events are used.
(() => {
	let active = false;
	let lastSent = 0;
	const refresh = (value) => {
		active = Boolean(value?.active);
	};
	chrome.storage.local.get("reeloRecording").then((s) => refresh(s.reeloRecording)).catch(() => undefined);
	chrome.storage.onChanged.addListener((changes) => {
		if (changes.reeloRecording) refresh(changes.reeloRecording.newValue);
	});

	const send = (kind, event) => {
		chrome.runtime
			.sendMessage({
				type: "reelo-cursor",
				t: Date.now(),
				x: event.clientX,
				y: event.clientY,
				w: window.innerWidth,
				h: window.innerHeight,
				kind,
			})
			.catch(() => undefined);
	};
	addEventListener(
		"mousemove",
		(event) => {
			if (!active) return;
			const now = performance.now();
			if (now - lastSent < 33) return;
			lastSent = now;
			send("move", event);
		},
		{ capture: true, passive: true },
	);
	addEventListener(
		"mousedown",
		(event) => {
			if (!active) return;
			send(event.button === 2 ? "right-click" : event.button === 1 ? "middle-click" : "click", event);
		},
		{ capture: true, passive: true },
	);
})();
