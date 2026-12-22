const form = document.getElementById("f");

chrome.storage.sync.get({ scale: 2 }, ({ scale }) => {
  const input = form.querySelector(`input[value="${scale}"]`);
  if (input) input.checked = true;
});

form.addEventListener("change", (e) => {
  chrome.storage.sync.set({ scale: parseFloat(e.target.value) });
});
