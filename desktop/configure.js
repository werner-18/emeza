const form = document.querySelector("#server-form");
const addressInput = document.querySelector("#server-url");
const message = document.querySelector("#form-message");
const connectButton = document.querySelector("#connect-button");

window.eMezaDesktop.getInitialServer().then(({ serverUrl, error }) => {
  if (serverUrl) addressInput.value = serverUrl;
  if (error) message.textContent = error;
}).catch((error) => {
  message.textContent = error.message || "Could not load the saved server address.";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";
  connectButton.disabled = true;
  connectButton.textContent = "Connecting…";
  try {
    await window.eMezaDesktop.saveServer(addressInput.value);
  } catch (error) {
    message.textContent = error.message || "Could not connect. Check the address and try again.";
    connectButton.disabled = false;
    connectButton.textContent = "Connect to E-Meza";
  }
});
