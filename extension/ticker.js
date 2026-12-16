// Steady timer for the recorder's compositor: ordinary timers are throttled in a background tab,
// but this worker keeps ticking while you are sharing another tab.
setInterval(() => postMessage(0), 1000 / 30);
