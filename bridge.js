// Isolated world: reads the saved scale (main.js can't use chrome.storage)
// and hands it to main.js through an attribute.
const publish = (scale) =>
  document.documentElement.setAttribute("data-lupa-scale", String(scale));

chrome.storage.sync.get({ scale: 2 }, (v) => publish(v.scale));
chrome.storage.onChanged.addListener((changes) => {
  if (changes.scale) publish(changes.scale.newValue);
});
