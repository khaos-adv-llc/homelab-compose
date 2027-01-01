// The sign-in works without this. It only stops a second tap while the router
// takes its few seconds.
const form = document.querySelector('.join');
const button = form.querySelector('button');
const label = button.textContent;
form.addEventListener('submit', () => { button.disabled = true; button.textContent = button.dataset.busy; });
addEventListener('pageshow', () => { button.disabled = false; button.textContent = label; });
